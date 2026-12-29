import type { Planner } from "@social-pilot/core";

import { Conversation, summarize, type ConversationChannel, type ConversationLimits, type ConversationSummary } from "./conversation.js";
import type { ChatImage, LlmClient, ToolDefinition } from "./llm/types.js";
import { createToolPolicy, toolTrust, withOverrides, type ToolDecision, type ToolPolicy } from "./policy.js";
import { buildSystemPrompt, dialectFromEnv, type AssistantDialect, type PromptContext } from "./prompt.js";
import { withSkillTools, type SkillSource } from "./skills.js";
import { isSmallTalk } from "./small-talk.js";
import { ConversationNotFoundError, type ConversationRepository } from "./store.js";
import { toToolDefinition, type ToolInfo, type ToolProvider } from "./tools.js";
import { runTurn, type TurnEvent } from "./turn.js";

export type AssistantOptions = {
  llm: Pick<LlmClient, "chat" | "stream">;
  tools: ToolProvider;
  repository: ConversationRepository;
  policy?: ToolPolicy;
  timeZone?: string;
  /** Cómo habla: español neutro (default) o rioplatense. Sin esto, ASSISTANT_DIALECT. */
  dialect?: AssistantDialect;
  limits?: Partial<ConversationLimits>;
  maxToolRounds?: number;
  systemPrompt?: (context: PromptContext) => string;
  /**
   * Organizador de la persona: su memoria de largo plazo entra al prompt y sus
   * decisiones de Ajustes sobre cada herramienta se aplican en cada turno.
   */
  planner?: Planner;
  /** Habilidades: su lista entra al prompt y el modelo lee cada una con `skill_read`. */
  skills?: SkillSource;
  /** Cuánto se reutiliza la lista de herramientas antes de volver a pedirla (default 60 s). */
  toolsTtlMs?: number;
  now?: () => Date;
};

export type RespondInput = {
  channel: ConversationChannel;
  text: string;
  /** Fotos que la persona sacó para este mensaje. No se guardan. */
  images?: readonly ChatImage[] | undefined;
  /** Conversación existente. Si falta, se crea una nueva. */
  conversationId?: string | undefined;
  /** Si la conversación no existe, se crea con este id (una conexión de voz). */
  createIfMissing?: boolean;
  /** Decisión explícita sobre una acción que espera confirmación. */
  confirmation?: "approve" | "reject" | undefined;
  signal?: AbortSignal | undefined;
  stream?: boolean;
  onEvent?: (event: TurnEvent) => void;
  /** Turno sin la persona (rutinas): nada queda esperando un "sí". */
  unattended?: boolean | undefined;
  /** Qué herramientas puede ver el modelo en este turno, además de lo que decida la política. */
  toolFilter?: ((tool: ToolInfo) => boolean) | undefined;
  /**
   * Herramientas solo de este turno (las del equipo de voz conectado). Nunca
   * tapan una herramienta del servidor con el mismo nombre.
   */
  extraTools?: ToolProvider | undefined;
};

export type RespondResult = {
  conversationId: string;
  text: string;
  conversation: ConversationSummary;
};

/**
 * Núcleo del asistente: una conversación guardada, un turno cancelable con
 * herramientas y la política de acciones. Lo usan la voz y el chat de texto.
 * Los turnos de una misma conversación se ejecutan de a uno.
 */
export class Assistant {
  private readonly options: AssistantOptions;
  private readonly policy: ToolPolicy;
  private readonly tools: ToolProvider;
  private readonly locks = new Map<string, Promise<unknown>>();
  private toolsCache: { at: number; tools: ToolInfo[] } | null = null;

  constructor(options: AssistantOptions) {
    this.options = options;
    this.policy = options.policy ?? createToolPolicy();
    this.tools = options.skills ? withSkillTools(options.tools, options.skills) : options.tools;
  }

  async respond(input: RespondInput): Promise<RespondResult> {
    const text = input.text.trim();
    if (!text && !input.confirmation) throw new Error("El mensaje está vacío.");
    const id = input.conversationId ?? crypto.randomUUID();
    return this.serialize(id, () => this.runRespond(id, { ...input, text }));
  }

  /** Herramientas que ve el modelo, con la decisión de la política para cada una. */
  async describeTools(): Promise<Array<ToolInfo & { decision: ToolDecision; defaultDecision: ToolDecision }>> {
    const [tools, policy] = await Promise.all([this.listTools(), this.currentPolicy()]);
    return tools.map((tool) => ({ ...tool, decision: policy.decide(tool), defaultDecision: this.policy.decide(tool) }));
  }

  /** La política base con lo que la persona fijó en Ajustes encima. */
  private async currentPolicy(): Promise<ToolPolicy> {
    if (!this.options.planner) return this.policy;
    const overrides = await this.options.planner.toolDecisions.get().catch(() => ({}));
    return Object.keys(overrides).length ? withOverrides(this.policy, overrides) : this.policy;
  }

  /** Lo que entra al prompt: si algo no se puede leer, el turno sigue sin eso. */
  private async memory(): Promise<Pick<PromptContext, "memory" | "blocks" | "journal" | "skills">> {
    const { planner, skills } = this.options;
    const [entries, blocks, journal, enabled] = await Promise.all([
      planner ? planner.memory.list().catch(() => []) : [],
      planner ? planner.memoryBlocks.list().catch(() => []) : [],
      planner ? planner.journal.recent().catch(() => []) : [],
      skills ? skills.enabled().catch(() => []) : [],
    ]);
    return {
      ...(planner
        ? {
            memory: entries.map((m) => ({ text: m.text, inferred: m.status === "inferred" })),
            blocks: blocks.map((b) => ({ id: b.id, text: b.text })),
            journal: journal.map((e) => ({ day: e.day, text: e.text })),
          }
        : {}),
      ...(enabled.length ? { skills: enabled } : {}),
    };
  }

  private async runRespond(id: string, input: RespondInput): Promise<RespondResult> {
    const { repository } = this.options;
    const now = this.options.now ?? (() => new Date());

    let record = input.conversationId ? await repository.get(id) : null;
    if (!record) {
      if (input.conversationId && !input.createIfMissing) throw new ConversationNotFoundError(id);
      record = repository.newRecord(input.channel, id);
    }
    const conversation = new Conversation(record, this.options.limits);

    const [base, extra, policy, memory] = await Promise.all([
      this.listTools(input.signal),
      input.extraTools ? input.extraTools.listTools({ signal: input.signal }).catch(() => []) : [],
      this.currentPolicy(),
      this.memory(),
    ]);
    const baseNames = new Set(base.map((tool) => tool.name));
    const own = extra.filter((tool) => !baseNames.has(tool.name));
    const ownNames = new Set(own.map((tool) => tool.name));
    const tools = [...base, ...own];
    const usable = input.toolFilter ? tools.filter(input.toolFilter) : tools;
    // Con herramientas en el historial se mandan igual: hay proveedores que lo exigen.
    const smallTalk =
      !input.unattended &&
      !input.confirmation &&
      !input.images?.length &&
      !conversation.pendingConfirmation &&
      isSmallTalk(input.text) &&
      !conversation.messages().some((message) => message.role === "tool");
    const visible: ToolDefinition[] = smallTalk ? [] : usable.filter((tool) => policy.decide(tool) !== "deny").map(toToolDefinition);
    const byName = new Map(usable.map((tool) => [tool.name, tool]));
    const promptFor = this.options.systemPrompt ?? buildSystemPrompt;

    const reply = await runTurn({
      conversation,
      systemPrompt: promptFor({ now: now(), timeZone: this.options.timeZone ?? "UTC", channel: record.channel, dialect: this.options.dialect ?? dialectFromEnv(), ...memory }),
      userText: input.text || (input.confirmation === "approve" ? "Sí, confirmo." : "No, cancelalo."),
      images: input.images,
      llm: this.options.llm,
      tools: visible,
      decide: (name) => {
        const tool = byName.get(name);
        return tool ? policy.decide(tool) : "deny";
      },
      trust: (name) => {
        const tool = byName.get(name);
        return tool ? toolTrust(tool) : undefined;
      },
      callTool: (name, args, options) =>
        input.extraTools && ownNames.has(name)
          ? input.extraTools.callTool(name, args, options)
          : this.tools.callTool(name, args, options),
      confirmation: input.confirmation,
      unattended: input.unattended,
      signal: input.signal,
      ...(input.stream !== undefined ? { stream: input.stream } : {}),
      ...(this.options.maxToolRounds !== undefined ? { maxToolRounds: this.options.maxToolRounds } : {}),
      now,
      ...(input.onEvent ? { onEvent: input.onEvent } : {}),
    });

    const saved = conversation.toRecord(now());
    await repository.save(saved);
    return { conversationId: id, text: reply, conversation: summarize(saved) };
  }

  private async listTools(signal?: AbortSignal): Promise<ToolInfo[]> {
    const ttl = this.options.toolsTtlMs ?? 60_000;
    const at = Date.now();
    if (this.toolsCache && at - this.toolsCache.at < ttl) return this.toolsCache.tools;
    const tools = await this.tools.listTools({ signal });
    this.toolsCache = { at, tools };
    return tools;
  }

  private async serialize<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(id) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(fn);
    this.locks.set(id, run);
    try {
      return await run;
    } finally {
      if (this.locks.get(id) === run) this.locks.delete(id);
    }
  }
}
