import type { ChatEvent, ChatMessageView, ChatToolView, ConversationView, PendingConfirmation } from "./api";

/** Lo que muestra el chat: el historial guardado más la respuesta que se está escribiendo. */
export type ChatState = {
  conversationId: string | null;
  messages: ChatMessageView[];
  /** Respuesta del asistente en curso; null cuando no hay turno abierto. */
  draft: ChatMessageView | null;
  pending: PendingConfirmation | null;
  error: string | null;
};

export const EMPTY_CHAT: ChatState = { conversationId: null, messages: [], draft: null, pending: null, error: null };

export function fromConversation(view: ConversationView): ChatState {
  return { conversationId: view.id, messages: view.messages, draft: null, pending: view.pendingConfirmation, error: null };
}

/** Empieza un turno: el mensaje del usuario se ve al instante y se abre la respuesta. */
export function startTurn(state: ChatState, text: string): ChatState {
  const messages = text ? [...state.messages, { role: "user" as const, content: text }] : state.messages;
  return { ...state, messages, draft: { role: "assistant", content: "", tools: [] }, error: null };
}

/** Id de la acción pendiente que devolvió una herramienta de borrador. */
export function actionIdOf(result: string): string | undefined {
  try {
    const parsed = JSON.parse(result) as { actionId?: unknown; status?: unknown };
    if (parsed && typeof parsed.actionId === "string" && parsed.status === "pending") return parsed.actionId;
  } catch {
    // Texto plano: no hay acción.
  }
  return undefined;
}

function updateTool(state: ChatState, id: string, patch: Partial<ChatToolView>): ChatState {
  if (!state.draft) return state;
  const tools = (state.draft.tools ?? []).map((tool) => (tool.id === id ? { ...tool, ...patch } : tool));
  return { ...state, draft: { ...state.draft, tools } };
}

export function applyChatEvent(state: ChatState, event: ChatEvent, now = new Date()): ChatState {
  switch (event.type) {
    case "conversation":
      return { ...state, conversationId: event.id };
    case "text":
      return state.draft ? { ...state, draft: { ...state.draft, content: state.draft.content + event.delta } } : state;
    case "tool_call": {
      if (!state.draft) return state;
      const tools = [...(state.draft.tools ?? []), { id: event.id, name: event.tool, status: "running" as const }];
      return { ...state, draft: { ...state.draft, tools } };
    }
    case "tool_result": {
      const actionId = actionIdOf(event.result);
      return updateTool(state, event.id, { status: "ok", ...(actionId ? { actionId } : {}) });
    }
    case "tool_error":
      return updateTool(state, event.id, { status: "error" });
    case "confirmation_required":
      return {
        ...updateTool(state, event.id, { status: "confirmation" }),
        pending: { tool: event.tool, args: event.args, requestedAt: now.toISOString() },
      };
    case "confirmation_resolved":
      return { ...state, pending: null };
    case "done": {
      const draft = state.draft;
      const keep = draft && (draft.content || draft.tools?.length);
      return { ...state, messages: keep ? [...state.messages, draft] : state.messages, draft: null };
    }
    case "error":
      return { ...state, draft: null, error: event.message };
  }
}

/** Cómo se lee cada herramienta en el chat. */
const TOOL_LABELS: Record<string, string> = {
  linkedin_get_quota_status: "Revisé los cupos del día",
  linkedin_get_persona: "Leí tu perfil",
  linkedin_draft_post: "Preparé un borrador de publicación",
  linkedin_draft_message_reply: "Preparé una respuesta",
  linkedin_draft_profile_update: "Preparé un cambio de perfil",
  linkedin_list_pending_actions: "Revisé lo pendiente",
  linkedin_execute_approved: "Publicar en LinkedIn",
};

export function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name.replace(/_/g, " ");
}
