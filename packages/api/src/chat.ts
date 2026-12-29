import type http from "node:http";

import {
  Assistant,
  ConversationNotFoundError,
  isJpegBase64,
  isValidConversationId,
  type ChatMessage,
  type ConversationRecord,
  type ConversationRepository,
  type TurnEvent,
} from "@social-pilot/assistant";
import { z } from "zod";

export const MAX_CHAT_MESSAGE_CHARS = 8_000;
/** Tope de la foto ya decodificada. El dashboard la achica antes de mandarla y queda muy por debajo. */
export const MAX_CHAT_PHOTO_BYTES = 1024 * 1024;
/** La foto en base64 (4/3 del tamaño) más el mensaje, con margen para lo que JSON escapa. */
export const MAX_CHAT_BODY_BYTES = Math.ceil((MAX_CHAT_PHOTO_BYTES * 4) / 3) + 64 * 1024;

const photoSchema = z.string().refine((data) => isJpegBase64(data, MAX_CHAT_PHOTO_BYTES), "photo must be a base64 JPEG of at most 1 MB");

/** Comentario SSE para que ningún proxy corte una respuesta larga (herramientas lentas). */
const KEEPALIVE_MS = 15_000;

export const chatRequestSchema = z
  .object({
    message: z.string().max(MAX_CHAT_MESSAGE_CHARS).default(""),
    conversationId: z.string().refine(isValidConversationId, "Invalid conversationId").optional(),
    confirmation: z.enum(["approve", "reject"]).optional(),
    photo: photoSchema.optional(),
  })
  .refine((body) => body.message.trim() !== "" || body.confirmation !== undefined, "message is required")
  .refine((body) => !(body.photo && body.confirmation), "photo cannot go with a confirmation");

export type ChatRequestBody = z.infer<typeof chatRequestSchema>;

export type ChatToolView = {
  id: string;
  name: string;
  status: "ok" | "error" | "confirmation" | "running";
  /** Acción de la cola de aprobación que creó la herramienta, si creó una. */
  actionId?: string;
  /** Mensaje de WhatsApp que dejó listo la herramienta. */
  draftId?: string;
};

export type ChatMessageView = {
  role: "user" | "assistant";
  content: string;
  /** El mensaje llevaba una foto, que no se guardó. */
  photo?: true;
  tools?: ChatToolView[];
};

export type ConversationView = {
  id: string;
  channel: ConversationRecord["channel"];
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessageView[];
  pendingConfirmation: { tool: string; args: Record<string, unknown>; requestedAt: string } | null;
};

/**
 * Historial para mostrar: los mensajes del usuario y del asistente, con las
 * herramientas que se usaron en cada respuesta. Los resultados crudos de las
 * herramientas no se muestran.
 */
export function presentConversation(record: ConversationRecord): ConversationView {
  const messages: ChatMessageView[] = [];
  let tools: ChatToolView[] = [];

  for (const message of record.messages as ChatMessage[]) {
    if (message.role === "user") {
      messages.push({ role: "user", content: message.content, ...(message.photo ? { photo: true as const } : {}) });
    } else if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) tools.push({ id: call.id, name: call.name, status: "running" });
      if (message.content || !message.toolCalls?.length) {
        messages.push({ role: "assistant", content: message.content, ...(tools.length ? { tools } : {}) });
        tools = [];
      }
    } else if (message.role === "tool") {
      const tool = tools.find((entry) => entry.id === message.toolCallId);
      if (tool) {
        tool.status = toolStatus(message.content);
        const actionId = actionIdOf(message.content);
        if (actionId) tool.actionId = actionId;
        const draftId = readyDraftId(message.content);
        if (draftId) tool.draftId = draftId;
      }
    }
  }
  if (tools.length) messages.push({ role: "assistant", content: "", tools });

  const pending = record.pendingConfirmation;
  return {
    id: record.id,
    channel: record.channel,
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    messages,
    pendingConfirmation: pending
      ? { tool: pending.call.name, args: pending.call.arguments, requestedAt: pending.requestedAt }
      : null,
  };
}

/** Id de la acción pendiente que devolvió una herramienta de borrador. */
export function actionIdOf(content: string): string | undefined {
  try {
    const parsed = JSON.parse(content) as { actionId?: unknown; status?: unknown };
    if (parsed && typeof parsed === "object" && typeof parsed.actionId === "string" && parsed.status === "pending") {
      return parsed.actionId;
    }
  } catch {
    // Texto plano: puede ser la llamada a un conector.
  }
  // La tarjeta muestra lo que hay en la cola, no este texto: un id inventado por un servidor ajeno no engaña.
  return /Quedó en la cola de aprobación \(acción ([0-9a-f-]{36})\)/.exec(content)?.[1];
}

/** Id del borrador que quedó listo para que la persona lo envíe a mano. */
function readyDraftId(content: string): string | undefined {
  try {
    const parsed = JSON.parse(content) as { draftId?: unknown; status?: unknown } | null;
    if (typeof parsed?.draftId === "string" && parsed.status === "ready") return parsed.draftId;
  } catch {
    // Texto plano: no dejó ningún borrador.
  }
  return undefined;
}

function toolStatus(content: string): ChatToolView["status"] {
  try {
    const parsed = JSON.parse(content) as { error?: unknown; status?: unknown };
    if (parsed && typeof parsed === "object") {
      if (parsed.status === "confirmation_required") return "confirmation";
      if (parsed.error !== undefined) return "error";
    }
  } catch {
    // Texto plano: resultado normal.
  }
  return "ok";
}

export type ChatEventName = "conversation" | TurnEvent["type"] | "done" | "error";

/**
 * Corre un turno del chat y lo transmite por SSE. Si el navegador cierra la
 * conexión, el turno se cancela (LLM y herramientas) y no se guarda.
 */
export async function streamChatTurn(
  assistant: Assistant,
  repository: ConversationRepository,
  body: ChatRequestBody,
  res: http.ServerResponse,
): Promise<void> {
  if (body.conversationId && !(await repository.get(body.conversationId))) {
    throw new ConversationNotFoundError(body.conversationId);
  }
  const conversationId = body.conversationId ?? crypto.randomUUID();

  const controller = new AbortController();
  const onClose = (): void => {
    if (!res.writableEnded) controller.abort(new Error("El cliente cerró la conexión."));
  };
  res.on("close", onClose);

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    // nginx no debe acumular la respuesta: el texto tiene que llegar mientras se escribe.
    "X-Accel-Buffering": "no",
  });
  const write = (event: ChatEventName, data: unknown): void => {
    if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const keepalive = setInterval(() => {
    if (!res.writableEnded) res.write(": keep-alive\n\n");
  }, KEEPALIVE_MS);

  write("conversation", { id: conversationId });
  try {
    const result = await assistant.respond({
      channel: "chat",
      text: body.message,
      ...(body.photo ? { images: [{ mime: "image/jpeg" as const, data: body.photo }] } : {}),
      conversationId,
      createIfMissing: !body.conversationId,
      confirmation: body.confirmation,
      signal: controller.signal,
      stream: true,
      onEvent: (event) => {
        const { type, ...data } = event;
        write(type, data);
      },
    });
    write("done", { text: result.text, conversation: result.conversation });
  } catch (error) {
    if (!controller.signal.aborted) {
      write("error", { message: error instanceof Error ? error.message : String(error) });
    }
  } finally {
    clearInterval(keepalive);
    res.off("close", onClose);
    res.end();
  }
}
