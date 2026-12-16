import { Conversation, summarize, type ConversationChannel, type ConversationLimits, type ConversationSummary } from "./conversation.js";
import type { LlmClient, ToolDefinition } from "./llm/types.js";
import { createToolPolicy, type ToolDecision, type ToolPolicy } from "./policy.js";
import { buildSystemPrompt, type PromptContext } from "./prompt.js";
import { ConversationNotFoundError, type ConversationRepository } from "./store.js";
import { toToolDefinition, type ToolInfo, type ToolProvider } from "./tools.js";
import { runTurn, type TurnEvent } from "./turn.js";

export type AssistantOptions = {
  llm: Pick<LlmClient, "chat" | "stream">;
  tools: ToolProvider;
  repository: ConversationRepository;
  policy?: ToolPolicy;
  timeZone?: string;
  limits?: Partial<ConversationLimits>;
  maxToolRounds?: number;
  systemPrompt?: (context: PromptContext) => string;
  /** Cuánto se reutiliza la lista de herramientas antes de volver a pedirla (default 60 s). */
  toolsTtlMs?: number;
  now?: () => Date;
};

export type RespondInput = {
  channel: ConversationChannel;
  text: string;
  /** Conversación existente. Si falta, se crea una nueva. */
  conversationId?: string | undefined;
  /** Si la conversación no existe, se crea con este id (una conexión de voz). */
  createIfMissing?: boolean;
  /** Decisión explícita sobre una acción que espera confirmación. */
  confirmation?: "approve" | "reject" | undefined;
  signal?: AbortSignal | undefined;
  stream?: boolean;
  onEvent?: (event: TurnEvent) => void;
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
  private readonly locks = new Map<string, Promise<unknown>>();
  private toolsCache: { at: number; tools: ToolInfo[] } | null = null;

  constructor(options: AssistantOptions) {
    this.options = options;
    this.policy = options.policy ?? createToolPolicy();
  }

  async respond(input: RespondInput): Promise<RespondResult> {
    const text = input.text.trim();
    if (!text && !input.confirmation) throw new Error("El mensaje está vacío.");
    const id = input.conversationId ?? crypto.randomUUID();
    return this.serialize(id, () => this.runRespond(id, { ...input, text }));
  }

  /** Herramientas que ve el modelo, con la decisión de la política para cada una. */
  async describeTools(): Promise<Array<ToolInfo & { decision: ToolDecision }>> {
    const tools = await this.listTools();
    return tools.map((tool) => ({ ...tool, decision: this.policy.decide(tool) }));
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

    const tools = await this.listTools(input.signal);
    const visible: ToolDefinition[] = tools.filter((tool) => this.policy.decide(tool) !== "deny").map(toToolDefinition);
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const promptFor = this.options.systemPrompt ?? buildSystemPrompt;

    const reply = await runTurn({
      conversation,
      systemPrompt: promptFor({ now: now(), timeZone: this.options.timeZone ?? "UTC", channel: record.channel }),
      userText: input.text || (input.confirmation === "approve" ? "Sí, confirmo." : "No, cancelalo."),
      llm: this.options.llm,
      tools: visible,
      decide: (name) => {
        const tool = byName.get(name);
        return tool ? this.policy.decide(tool) : "deny";
      },
      callTool: (name, args, options) => this.options.tools.callTool(name, args, options),
      confirmation: input.confirmation,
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
    const tools = await this.options.tools.listTools({ signal });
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
