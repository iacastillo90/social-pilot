import type { IncomingMessage, ServerResponse } from "node:http";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { bearerToken, PostRuleError, safeTokenEqual, UNCERTAIN_META, WHATSAPP_LINK_MAX_CHARS, WHATSAPP_WEB_SEND_TOOL } from "@social-pilot/core";
import { z } from "zod";

import { NotDeliveredError, PAGE_STATES, UnknownDeliveryError, type BridgeStatus, type WhatsAppWebBridge } from "./bridge.js";

const STATUS_TEXT: Record<BridgeStatus, string> = {
  ready: "Hay una sesión de WhatsApp Web abierta y lista para enviar.",
  login: "WhatsApp Web está abierto, pero falta iniciar sesión.",
  loading: "WhatsApp Web está cargando.",
  closed: "No hay ninguna pestaña de WhatsApp Web abierta con la extensión.",
};

/**
 * Servidor MCP que envía por la pestaña de WhatsApp Web de la persona. No lee
 * chats: solo escribe el texto aprobado en el chat de ese número. Enviar no lleva
 * `readOnlyHint`, así que espera en la cola la aprobación de la persona.
 */
export function createWhatsAppWebServer(bridge: WhatsAppWebBridge): McpServer {
  const server = new McpServer({ name: "social-pilot-whatsapp-web", version: "1.0.0" });
  const status = bridge.status();

  server.registerTool(
    "whatsapp_web_status",
    {
      description: "Dice si la persona tiene abierta su sesión de WhatsApp Web. No lee mensajes ni contactos.",
      inputSchema: z.object({}).strict(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => ({ content: [{ type: "text", text: STATUS_TEXT[bridge.status()] }] }),
  );

  server.registerTool(
    WHATSAPP_WEB_SEND_TOOL,
    {
      // El estado va en la descripción: el modelo lo sabe sin una llamada de más.
      description:
        status === "ready"
          ? "Envía un mensaje desde la sesión de WhatsApp Web de la persona, que ahora está abierta. Úsala cuando pida escribirle a alguien y tengas el número con código de país; no lo inventes. Sin número, usa whatsapp_prepare_message."
          : `Envía un mensaje desde WhatsApp Web, pero ahora no se puede: ${STATUS_TEXT[status]} Usa whatsapp_prepare_message.`,
      inputSchema: z
        .object({
          to: z.string().min(8).max(20).describe("Número con código de país"),
          contactName: z.string().trim().min(1).max(100).optional().describe("A quién va, como lo nombró la persona"),
          text: z.string().trim().min(1).max(WHATSAPP_LINK_MAX_CHARS),
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    async ({ to, text }): Promise<CallToolResult> => {
      try {
        await bridge.send({ to, text });
        return { content: [{ type: "text", text: "Enviado desde tu WhatsApp Web." }] };
      } catch (error) {
        const known = error instanceof NotDeliveredError || error instanceof PostRuleError || error instanceof UnknownDeliveryError;
        return {
          isError: true,
          content: [{ type: "text", text: known ? error.message : "No sé si salió: falló el servidor de WhatsApp Web. Revisa el chat antes de repetirlo." }],
          ...(error instanceof UnknownDeliveryError || !known ? { _meta: { [UNCERTAIN_META]: true } } : {}),
        };
      }
    },
  );

  return server;
}

const pollSchema = z.object({ tab: z.number().int(), state: z.enum(PAGE_STATES) }).strict();
const beginSchema = z.object({ id: z.string().max(64) }).strict();
const finishSchema = z.object({ id: z.string().max(64), outcome: z.enum(["sent", "failed", "uncertain"]), detail: z.string().max(300).optional() }).strict();
const BODY_MAX = 4096;

async function readBody(request: IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of request) {
    body += String(chunk);
    if (body.length > BODY_MAX) throw new Error("Body too large");
  }
  return JSON.parse(body);
}

/** Rutas `/extension/*`: solo una extensión del navegador con la contraseña. Devuelve si atendió el pedido. */
export function createExtensionRoutes(bridge: WhatsAppWebBridge, token: string) {
  return async (request: IncomingMessage, response: ServerResponse, pathname: string): Promise<boolean> => {
    if (!pathname.startsWith("/extension/")) return false;
    const reply = (status: number, body: unknown): true => {
      if (!response.destroyed) response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
      return true;
    };
    // Una página web cualquiera no puede fingir este origen.
    const origin = request.headers.origin;
    if (origin !== undefined && !/^(chrome|moz)-extension:\/\/[\w-]+$/.test(origin)) return reply(403, { error: "Origin not allowed" });
    if (!safeTokenEqual(token, bearerToken(request.headers.authorization))) return reply(401, { error: "Missing or invalid token" });
    if (request.method !== "POST") return reply(405, { error: "Method not allowed" });
    let body: unknown;
    try {
      body = await readBody(request);
    } catch {
      return reply(400, { error: "Invalid body" });
    }
    const parse = <T>(schema: z.ZodType<T>): T | undefined => schema.safeParse(body).data;

    if (pathname === "/extension/poll") {
      const page = parse(pollSchema);
      if (!page) return reply(400, { error: "Invalid body" });
      const gone = new AbortController();
      response.once("close", () => gone.abort());
      return reply(200, { job: (await bridge.poll(page, gone.signal)) ?? null });
    }
    if (pathname === "/extension/begin") {
      const input = parse(beginSchema);
      return input ? reply(200, { ok: bridge.begin(input.id) }) : reply(400, { error: "Invalid body" });
    }
    if (pathname === "/extension/finish") {
      const input = parse(finishSchema);
      return input ? reply(200, { ok: bridge.finish(input.id, input.outcome, input.detail) }) : reply(400, { error: "Invalid body" });
    }
    return reply(404, { error: "Not found" });
  };
}
