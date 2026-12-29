import type { ChatEvent, ChatMessageView, ChatToolView, ConversationView, PendingConfirmation, VoiceServerMessage } from "./api";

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
export function startTurn(state: ChatState, text: string, photo = false): ChatState {
  const messages = text ? [...state.messages, { role: "user" as const, content: text, ...(photo ? { photo: true as const } : {}) }] : state.messages;
  return { ...state, messages, draft: { role: "assistant", content: "", tools: [] }, error: null };
}

/** Id de la acción pendiente que devolvió una herramienta de borrador. */
export function actionIdOf(result: string): string | undefined {
  try {
    const parsed = JSON.parse(result) as { actionId?: unknown; status?: unknown };
    if (parsed && typeof parsed.actionId === "string" && parsed.status === "pending") return parsed.actionId;
  } catch {
    // Texto plano: puede ser la llamada a un conector.
  }
  return /Quedó en la cola de aprobación \(acción ([0-9a-f-]{36})\)/.exec(result)?.[1];
}

/** Id del mensaje de WhatsApp que quedó listo para enviar a mano. */
export function readyDraftId(result: string): string | undefined {
  try {
    const parsed = JSON.parse(result) as { draftId?: unknown; status?: unknown } | null;
    if (typeof parsed?.draftId === "string" && parsed.status === "ready") return parsed.draftId;
  } catch {
    // Texto plano: no hay borrador.
  }
  return undefined;
}

function updateTool(state: ChatState, id: string, patch: Partial<ChatToolView>): ChatState {
  if (!state.draft) return state;
  const tools = (state.draft.tools ?? []).map((tool) => (tool.id === id ? { ...tool, ...patch } : tool));
  return { ...state, draft: { ...state.draft, tools } };
}

/** Cierra el turno: la respuesta en curso pasa al historial si dijo o hizo algo. */
export function closeTurn(state: ChatState): ChatState {
  const draft = state.draft;
  const keep = draft && (draft.content || draft.tools?.length);
  return { ...state, messages: keep ? [...state.messages, draft] : state.messages, draft: null };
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
      const draftId = readyDraftId(event.result);
      return updateTool(state, event.id, { status: "ok", ...(actionId ? { actionId } : {}), ...(draftId ? { draftId } : {}) });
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
    case "done":
      return closeTurn(state);
    case "error":
      return { ...state, draft: null, error: event.message };
  }
}

/**
 * Lo que dice el servidor de voz, puesto en el mismo chat. Un turno de voz se
 * abre al pasar a "pensando"; la transcripción entra como mensaje del usuario
 * antes de la respuesta, y el turno se cierra con el texto final.
 */
export function applyVoiceMessage(state: ChatState, msg: VoiceServerMessage, now = new Date()): ChatState {
  switch (msg.type) {
    case "state":
      if (msg.state === "thinking" && !state.draft) return { ...startTurn(state, ""), pending: null };
      if ((msg.state === "listening" || msg.state === "idle") && state.draft) return closeTurn(state);
      return state;
    case "transcription":
      if (!msg.text) return { ...state, draft: null };
      // Pudo quedar abierta la respuesta anterior: si la frase sigue, no vale; si es otra, ya terminó.
      return startTurn(msg.continued ? withoutUnanswered(state) : { ...closeTurn(state), pending: null }, msg.text);
    case "conversation":
      return applyChatEvent(state, { type: "conversation", id: msg.id });
    case "response_delta":
      return applyChatEvent(state, { type: "text", delta: msg.text });
    case "response_text":
      if (!state.draft) return state;
      return { ...state, draft: { ...state.draft, content: state.draft.content || msg.text } };
    case "tool":
      if (msg.status === "running") return applyChatEvent(state, { type: "tool_call", id: msg.id, tool: msg.name, args: {} });
      if (msg.status === "ok") return applyChatEvent(state, { type: "tool_result", id: msg.id, tool: msg.name, result: "" });
      return applyChatEvent(state, { type: "tool_error", id: msg.id, tool: msg.name, message: "" });
    case "confirmation_required":
      return { ...state, pending: { tool: msg.tool, args: msg.args, requestedAt: now.toISOString() } };
    case "error":
      return { ...state, error: msg.message };
    default:
      return state;
  }
}

/** Si la frase nueva ya incluye la anterior sin responder, esa se quita para no verla dos veces. */
function withoutUnanswered(state: ChatState): ChatState {
  const last = state.messages.map((m) => m.role).lastIndexOf("user");
  return { ...state, messages: last >= 0 ? state.messages.slice(0, last) : state.messages, draft: null, pending: null };
}

/** Cómo se lee cada herramienta en el chat. */
const TOOL_LABELS: Record<string, string> = {
  linkedin_get_quota_status: "Revisé los cupos del día",
  linkedin_get_persona: "Leí tu perfil",
  linkedin_draft_post: "Preparé un borrador de publicación",
  social_draft_post: "Preparé un borrador de publicación",
  whatsapp_draft_message: "Preparé un mensaje de WhatsApp",
  whatsapp_prepare_message: "Dejé listo un mensaje de WhatsApp",
  linkedin_draft_message_reply: "Preparé una respuesta",
  linkedin_draft_profile_update: "Preparé un cambio de perfil",
  linkedin_list_pending_actions: "Revisé lo pendiente",
  linkedin_execute_approved: "Ejecutar una acción aprobada",
};

export function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name.replace(/_/g, " ");
}
