import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import {
  ActionService,
  ActionStateError,
  createApprovalsStore,
  createAuditLog,
  createDraftLog,
  createPersonaStore,
  createPlanner,
  MemoryIndex,
  createQuotaStore,
  personaBrief,
  webSearchConfigFromEnv,
  type Planner,
  type WebSearchConfig,
  type ApprovalsStore,
  type AuditLog,
  type DraftLog,
  type PersonaStore,
  type NetworkPublisher,
  type PostPublisher,
  type QuotaStore,
  type SocialNetwork,
  networkOf,
} from "@social-pilot/core";

import { ASSISTANT_TOOLS, type AssistantToolDeps, type AssistantToolName } from "./tools/assistant.js";
import { INBOX_TOOLS, type InboxToolDeps, type InboxToolName } from "./tools/inbox.js";
import { CALENDAR_TOOLS, type CalendarToolDeps } from "./tools/calendar.js";
import { TOOL_CONTRACTS } from "./tools/contracts.js";

export { ASSISTANT_TOOLS, looksSecret, type AssistantToolName } from "./tools/assistant.js";

export { TOOL_CONTRACTS, type ToolContractName } from "./tools/contracts.js";

export const MCP_SERVER_NAME = "linkedin-assistant";

export type Adapter = PostPublisher;

export type ServerDependencies = {
  approvalsStore: ApprovalsStore;
  auditLog: AuditLog;
  quotaStore?: QuotaStore | undefined;
  draftLog?: DraftLog | undefined;
  /** Perfil formal que el humano armó en el dashboard (solo lectura para el agente). */
  personaStore?: PersonaStore | undefined;
  adapter?: Adapter | undefined;
  /** Arma el adapter en cada ejecución (credenciales guardadas desde el dashboard). */
  resolvePublisher?: (() => Promise<Adapter | undefined>) | undefined;
  /** Publicadores de Facebook, Instagram, TikTok, Telegram, Bluesky y WhatsApp; sin esto, esas acciones no se ejecutan. */
  resolveNetworkPublisher?: ((network: Exclude<SocialNetwork, "linkedin">) => Promise<NetworkPublisher | undefined>) | undefined;
  /** Tareas, notas, recordatorios, agenda y memoria. Por defecto, el del almacenamiento. */
  planner?: Planner | undefined;
  /** Buscador web; por defecto según WEB_SEARCH_URL o BRAVE_SEARCH_API_KEY. */
  webSearch?: WebSearchConfig | undefined;
  /** Búsqueda en la memoria; por defecto, sobre la carpeta del planner. */
  memoryIndex?: MemoryIndex | undefined;
  /** Solo tests: fetch de la búsqueda y la lectura web. */
  webFetch?: typeof fetch | undefined;
  /** Bandeja de entrada; sin ella no hay herramientas inbox_*. */
  inbox?: InboxToolDeps["inbox"] | undefined;
  /** Respuestas de correo a la cola; sin esto no hay inbox_draft_reply. */
  queueEmailReply?: InboxToolDeps["queueEmailReply"];
  /** Calendarios propios por CalDAV (solo lectura); sin esto no hay calendar_external_list. */
  externalCalendar?: CalendarToolDeps["externalCalendar"] | undefined;
};

type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export interface ToolHandlers {
  linkedin_get_quota_status: (args?: unknown) => Promise<ToolResult>;
  linkedin_get_persona: (args?: unknown) => Promise<ToolResult>;
  linkedin_draft_post: (args: unknown) => Promise<ToolResult>;
  social_draft_post: (args: unknown) => Promise<ToolResult>;
  whatsapp_draft_message: (args: unknown) => Promise<ToolResult>;
  whatsapp_prepare_message: (args: unknown) => Promise<ToolResult>;
  linkedin_draft_message_reply: (args: unknown) => Promise<ToolResult>;
  linkedin_draft_profile_update: (args: unknown) => Promise<ToolResult>;
  linkedin_list_pending_actions: (args: unknown) => Promise<ToolResult>;
  linkedin_execute_approved: (args: unknown) => Promise<ToolResult>;
}

function ok(output: Record<string, unknown>, text?: string): ToolResult {
  return {
    content: [{ type: "text", text: text ?? JSON.stringify(output) }],
    structuredContent: output,
  };
}

/**
 * Handlers de las herramientas MCP. Ninguna aprueba ni rechaza: eso lo hace un
 * humano desde la CLI (`scripts/approve.ts`) o el dashboard web.
 */
export function createToolHandlers(deps: ServerDependencies): ToolHandlers {
  const quotaStore = deps.quotaStore ?? createQuotaStore();
  const service = new ActionService({
    approvalsStore: deps.approvalsStore,
    auditLog: deps.auditLog,
    quotaStore,
    draftLog: deps.draftLog ?? createDraftLog(),
    publisher: deps.adapter,
    resolvePublisher: deps.resolvePublisher,
    resolveNetworkPublisher: deps.resolveNetworkPublisher,
  });

  return {
    linkedin_get_quota_status: async (args = {}) => {
      TOOL_CONTRACTS.linkedin_get_quota_status.input.parse(args);
      const status = await quotaStore.status();
      return ok(status, JSON.stringify(status, null, 2));
    },

    linkedin_get_persona: async (args = {}) => {
      TOOL_CONTRACTS.linkedin_get_persona.input.parse(args);
      const persona = await (deps.personaStore ?? createPersonaStore()).get();
      const { updatedAt: _updatedAt, ...plan } = persona.plan;
      const output = {
        brief: personaBrief(persona),
        insights: persona.insights.map((i) => ({ kind: i.kind, text: i.text, sources: i.sources })),
        plan,
      };
      return ok(output, output.brief);
    },

    linkedin_draft_post: async (args) => {
      const validated = TOOL_CONTRACTS.linkedin_draft_post.input.parse(args);
      const action = await service.draftPost(validated);
      return ok({
        actionId: action.id,
        preview: validated.text,
        payloadHash: action.payloadHash,
        expiresAt: action.expiresAt,
        status: "pending" as const,
      });
    },

    social_draft_post: async (args) => {
      const validated = TOOL_CONTRACTS.social_draft_post.input.parse(args);
      const action = await service.draftPost({
        text: validated.text,
        visibility: validated.visibility,
        ...(validated.network !== "linkedin" ? { network: validated.network } : {}),
        ...(validated.imageMediaId ? { imageMediaId: validated.imageMediaId } : {}),
        ...(validated.videoMediaId ? { videoMediaId: validated.videoMediaId } : {}),
      });
      return ok({
        actionId: action.id,
        network: validated.network,
        preview: validated.text,
        payloadHash: action.payloadHash,
        expiresAt: action.expiresAt,
        status: "pending" as const,
      });
    },

    whatsapp_draft_message: async (args) => {
      const validated = TOOL_CONTRACTS.whatsapp_draft_message.input.parse(args);
      const action = await service.draftMessage(validated);
      const payload = action.payload as { to: string; text: string };
      return ok({
        actionId: action.id,
        to: payload.to,
        preview: payload.text,
        payloadHash: action.payloadHash,
        expiresAt: action.expiresAt,
        status: "pending" as const,
      });
    },

    whatsapp_prepare_message: async (args) => {
      const validated = TOOL_CONTRACTS.whatsapp_prepare_message.input.parse(args);
      const draft = await service.prepareWhatsAppLink(validated);
      return ok({
        draftId: draft.id,
        ...(draft.to ? { to: draft.to } : {}),
        ...(draft.contactName ? { contactName: draft.contactName } : {}),
        preview: draft.draft,
        status: "ready" as const,
        note: `Not sent. The human opens it with the "Abrir en WhatsApp" button (in the chat or in Hoy) and presses send.${draft.to ? "" : " Without a number, WhatsApp asks who to send it to."}`,
      });
    },

    linkedin_draft_message_reply: async (args) => {
      const validated = TOOL_CONTRACTS.linkedin_draft_message_reply.input.parse(args);
      return ok(await service.draftMessageReply(validated));
    },

    linkedin_draft_profile_update: async (args) => {
      const validated = TOOL_CONTRACTS.linkedin_draft_profile_update.input.parse(args);
      return ok(await service.draftProfileUpdate(validated));
    },

    linkedin_list_pending_actions: async (args) => {
      const validated = TOOL_CONTRACTS.linkedin_list_pending_actions.input.parse(args ?? {});
      const actions = await deps.approvalsStore.list(validated.status);
      const result = actions.map((a) => ({
        actionId: a.id,
        type: a.type,
        network: a.type === "connector_call" ? "conector" : networkOf(a),
        ...(a.type === "connector_call" ? { summary: String((a.payload as { summary?: unknown }).summary ?? "") } : {}),
        status: a.status,
        createdAt: a.createdAt,
        expiresAt: a.expiresAt,
      }));
      return ok({ actions: result }, JSON.stringify(result, null, 2));
    },

    linkedin_execute_approved: async (args) => {
      const validated = TOOL_CONTRACTS.linkedin_execute_approved.input.parse(args);
      // Si la persona la aprobó para una hora, la publica el programador a esa
      // hora (o ella misma desde el panel): un modelo no la adelanta.
      const target = await deps.approvalsStore.get(validated.actionId);
      if (target?.status === "approved" && target.scheduledFor && Date.parse(target.scheduledFor) > Date.now()) {
        throw new ActionStateError(
          `Cannot execute action: a human scheduled it for ${target.scheduledFor} (programada). The scheduler publishes it then; only the human can publish it earlier from the dashboard.`,
        );
      }
      const executed = await service.execute(validated.actionId, "MCP server");
      return ok({
        actionId: executed.id,
        status: "executed" as const,
        result: executed.result,
      });
    },
  };
}

const TOOL_DESCRIPTIONS: Record<keyof ToolHandlers, string> = {
  linkedin_get_quota_status: "Get the current daily quota status for each network and action",
  linkedin_get_persona:
    "Read the user's formal profile (summary, experience, skills, topics, tone and editorial plan) curated in the dashboard. Use it to write drafts in the user's voice. Read-only.",
  linkedin_draft_post: "Draft a LinkedIn post (creates a pending action; a human must approve it)",
  social_draft_post:
    "Draft a post for linkedin, facebook, instagram, tiktok, telegram (the person's channel) or bluesky (creates a pending action; a human must approve it). Instagram needs imageMediaId; TikTok needs videoMediaId and takes no image; Telegram takes up to 4096 characters, or 1024 with an image; Bluesky takes up to 300 characters. Media ids come from the dashboard materials.",
  whatsapp_draft_message:
    "Draft a WhatsApp message from the user's WhatsApp Business account (official Cloud API) to a phone number in international format, e.g. 56912345678 (creates a pending action; a human must approve it before it is sent). Only when the user asks for the business account; for their own WhatsApp use whatsapp_prepare_message.",
  whatsapp_prepare_message:
    "Leave a message ready in the user's own WhatsApp (e.g. 'escríbele a Juan que llego tarde'). Nothing is sent: a button opens the chat with the text and the user presses send. Look up the number with memory_search first; if it is not there, omit `to` (WhatsApp asks for the contact) and never guess it. When the user gives you a contact's number, save it with memory_save.",
  linkedin_draft_message_reply:
    "Draft a message reply (returns draft text for the human to apply). Pass receivedMessage and contactName when known so the human sees the context.",
  linkedin_draft_profile_update:
    "Draft a profile update (returns draft text for the human to apply). Pass currentText when the user shared it so the dashboard can compare.",
  linkedin_list_pending_actions: "List actions, their network and their approval status",
  linkedin_execute_approved: "Execute an action a human already approved",
};

/**
 * Pistas MCP para los clientes (y para la política del asistente): qué
 * herramientas solo leen y cuál publica de verdad.
 */
export const TOOL_ANNOTATIONS: Record<keyof ToolHandlers, { readOnlyHint: boolean; destructiveHint?: boolean; openWorldHint?: boolean }> = {
  linkedin_get_quota_status: { readOnlyHint: true, openWorldHint: false },
  linkedin_get_persona: { readOnlyHint: true, openWorldHint: false },
  linkedin_list_pending_actions: { readOnlyHint: true, openWorldHint: false },
  // Los borradores no publican: crean una acción pendiente o un texto para el humano.
  linkedin_draft_post: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  social_draft_post: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  whatsapp_draft_message: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  whatsapp_prepare_message: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  linkedin_draft_message_reply: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  linkedin_draft_profile_update: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  // Publica en la red lo que un humano ya aprobó.
  linkedin_execute_approved: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
};

export function createMcpServer(deps?: ServerDependencies): Server {
  const handlers = createToolHandlers({
    approvalsStore: deps?.approvalsStore ?? createApprovalsStore(),
    auditLog: deps?.auditLog ?? createAuditLog(),
    quotaStore: deps?.quotaStore ?? createQuotaStore(),
    draftLog: deps?.draftLog ?? createDraftLog(),
    personaStore: deps?.personaStore ?? createPersonaStore(),
    adapter: deps?.adapter,
    resolvePublisher: deps?.resolvePublisher,
    resolveNetworkPublisher: deps?.resolveNetworkPublisher,
  });

  const server = new McpServer({ name: MCP_SERVER_NAME, version: "0.1.0" }, { capabilities: { tools: {} } });

  for (const name of Object.keys(TOOL_CONTRACTS) as (keyof ToolHandlers)[]) {
    const contract = TOOL_CONTRACTS[name];
    server.registerTool(
      name,
      { description: TOOL_DESCRIPTIONS[name], inputSchema: contract.input, annotations: TOOL_ANNOTATIONS[name] },
      async (args: unknown) => {
        try {
          return await handlers[name](args ?? {});
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return { content: [{ type: "text" as const, text: message }], isError: true };
        }
      },
    );
  }

  const planner = deps?.planner ?? createPlanner();
  const assistantDeps: AssistantToolDeps = {
    planner,
    webSearch: deps?.webSearch ?? webSearchConfigFromEnv(),
    memoryIndex: deps?.memoryIndex ?? new MemoryIndex({ storageDir: planner.storageDir }),
    fetchImpl: deps?.webFetch,
  };
  for (const name of Object.keys(ASSISTANT_TOOLS) as AssistantToolName[]) {
    const definition = ASSISTANT_TOOLS[name];
    server.registerTool(
      name,
      { description: definition.description, inputSchema: definition.input, annotations: definition.annotations },
      async (args: unknown) => {
        try {
          const output = await definition.run(assistantDeps, definition.input.parse(args ?? {}) as never);
          return { content: [{ type: "text" as const, text: JSON.stringify(output) }], structuredContent: output };
        } catch (error) {
          const message = error instanceof z.ZodError ? `Datos inválidos: ${error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` : error instanceof Error ? error.message : String(error);
          return { content: [{ type: "text" as const, text: message }], isError: true };
        }
      },
    );
  }

  if (deps?.externalCalendar) {
    const calendarDeps: CalendarToolDeps = { externalCalendar: deps.externalCalendar };
    const definition = CALENDAR_TOOLS.calendar_external_list;
    server.registerTool(
      "calendar_external_list",
      { description: definition.description, inputSchema: definition.input, annotations: definition.annotations },
      async (args: unknown) => {
        try {
          const output = await definition.run(calendarDeps, definition.input.parse(args ?? {}));
          return { content: [{ type: "text" as const, text: JSON.stringify(output) }], structuredContent: output };
        } catch (error) {
          const message = error instanceof z.ZodError ? `Datos inválidos: ${error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` : error instanceof Error ? error.message : String(error);
          return { content: [{ type: "text" as const, text: message }], isError: true };
        }
      },
    );
  }

  if (deps?.inbox) {
    const inboxDeps: InboxToolDeps = { inbox: deps.inbox, queueEmailReply: deps.queueEmailReply };
    for (const name of Object.keys(INBOX_TOOLS) as InboxToolName[]) {
      const definition = INBOX_TOOLS[name];
      if (definition.needsReply && !deps.queueEmailReply) continue;
      server.registerTool(
        name,
        { description: definition.description, inputSchema: definition.input, annotations: definition.annotations },
        async (args: unknown) => {
          try {
            const output = await definition.run(inboxDeps, definition.input.parse(args ?? {}) as never);
            return { content: [{ type: "text" as const, text: JSON.stringify(output) }], structuredContent: output };
          } catch (error) {
            const message = error instanceof z.ZodError ? `Datos inválidos: ${error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` : error instanceof Error ? error.message : String(error);
            return { content: [{ type: "text" as const, text: message }], isError: true };
          }
        },
      );
    }
  }

  return server;
}

export type Server = McpServer;

export async function startMcpServer(deps?: ServerDependencies): Promise<Server> {
  const server = createMcpServer(deps);
  await server.connect(new StdioServerTransport());
  return server;
}

export * from "./in-process.js";
