import { ConversationNotFoundError } from "@social-pilot/assistant";

import { chatRequestSchema, MAX_CHAT_BODY_BYTES, presentConversation, streamChatTurn } from "../chat.js";
import { HttpError, readJson, send, type Route } from "../http.js";
import type { ApiContext } from "./context.js";

function channelParam(url: URL): "chat" | "voice" | "telegram" | "routine" | undefined {
  const channel = url.searchParams.get("channel");
  if (channel === null) return undefined;
  if (channel === "chat" || channel === "voice" || channel === "telegram" || channel === "routine") return channel;
  throw new HttpError(400, "channel must be chat, voice, telegram or routine");
}

/** Chat en streaming, historial de conversaciones, pases de voz y herramientas del asistente. */
export function chatRoutes(ctx: ApiContext): Route {
  const { deps } = ctx;
  return async ({ req, res, url, method, parts }) => {
    if (method === "POST" && url.pathname === "/api/chat") {
      const chat = ctx.requireChat();
      const body = chatRequestSchema.parse(await readJson(req, MAX_CHAT_BODY_BYTES));
      await streamChatTurn(chat.assistant, chat.conversations, body, res);
      return true;
    }

    if (parts[1] === "conversations") {
      const { conversations } = ctx.requireChat();
      const id = parts[2];
      if (method === "GET" && parts.length === 2) {
        const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50) || 50, 1), 200);
        // Sin canal: lo que habló la persona (chat y voz). Las corridas de rutinas se piden aparte.
        const channel = channelParam(url);
        send(res, 200, { conversations: await conversations.list({ limit, ...(channel ? { channel } : { exclude: ["routine"] }) }) });
        return true;
      }
      if (id && parts.length === 3 && method === "GET") {
        send(res, 200, presentConversation(await conversations.require(id)));
        return true;
      }
      if (id && parts.length === 3 && method === "DELETE") {
        if (!(await conversations.delete(id))) throw new ConversationNotFoundError(id);
        send(res, 200, { ok: true });
        return true;
      }
      return false;
    }

    if (method === "POST" && url.pathname === "/api/voice/session") {
      if (!deps.voiceSessions) throw new HttpError(501, "La voz no está configurada en esta API.");
      await readJson(req);
      send(res, 200, await deps.voiceSessions());
      return true;
    }

    if (method === "GET" && url.pathname === "/api/assistant/tools") {
      send(res, 200, { tools: await ctx.requireChat().assistant.describeTools() });
      return true;
    }

    return false;
  };
}
