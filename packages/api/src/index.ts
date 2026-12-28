import crypto from "node:crypto";
import http from "node:http";

import { z } from "zod";

import type { Assistant, ConversationRepository, RoutineEngine } from "@social-pilot/assistant";
import { bearerToken, safeTokenEqual, type ActionService, type Logger } from "@social-pilot/core";

import type { ApprovalExecutor } from "./executor.js";
import { HttpError, send, setSecurityHeaders, statusOf, type Route, type RouteRequest } from "./http.js";
import { actionRoutes, draftRoutes } from "./routes/actions.js";
import { chatRoutes } from "./routes/chat.js";
import { connectorRoutes } from "./routes/connectors.js";
import { createApiContext, type ApiDependencies } from "./routes/context.js";
import { mediaRoutes } from "./routes/media.js";
import { organizerRoutes } from "./routes/organizer.js";
import { personaRoutes, profileRoutes } from "./routes/profile.js";
import { publicRoutes } from "./routes/public.js";
import { routineRoutes } from "./routes/routines.js";
import { settingsRoutes } from "./routes/settings.js";
import { skillRoutes } from "./routes/skills.js";
import { systemRoutes } from "./routes/system.js";
import { telegramRoutes } from "./routes/telegram.js";

export { CLIENT_HEADER } from "./http.js";
export { EXECUTOR_OWNER, routeConnectorCall, withMediaImages, type ApiDependencies } from "./routes/context.js";

/**
 * API HTTP del dashboard. Expone lectura del estado y las decisiones humanas
 * (aprobar, rechazar, ejecutar) sobre las mismas reglas que el servidor MCP.
 * Cada área vive en `routes/`; aquí solo se ordenan y se protege el token.
 */
export function createApiHandler(deps: ApiDependencies): http.RequestListener {
  return createApi(deps).handler;
}

/**
 * Servidor HTTP de la API. `routines` es el motor que el programador de main
 * hace correr; `chat`, el asistente que también atiende el bot de Telegram;
 * `actions` y `executor`, la cola y quien ejecuta lo aprobado para ejecutar ya.
 */
export type ApiServer = http.Server & {
  routines: RoutineEngine | undefined;
  actions: ActionService;
  executor: ApprovalExecutor;
  chat: { assistant: Assistant; conversations: ConversationRepository; ready: () => Promise<boolean> } | undefined;
};

export function createApiServer(deps: ApiDependencies): ApiServer {
  const { handler, ctx } = createApi(deps);
  const chat = ctx.chat ? { ...ctx.chat, ready: deps.llm ? async () => true : ctx.assistantConfigured } : undefined;
  return Object.assign(http.createServer(handler), { routines: ctx.routineEngine, chat, actions: ctx.service, executor: ctx.executor });
}

function createApi(deps: ApiDependencies): { handler: http.RequestListener; ctx: ReturnType<typeof createApiContext> } {
  const ctx = createApiContext(deps);
  const { logger } = ctx;
  const open = publicRoutes(ctx);
  // Áreas con token, en orden. Cada una atiende su prefijo o deja pasar.
  const areas: Route[] = [
    systemRoutes(ctx),
    mediaRoutes(ctx),
    profileRoutes(ctx),
    personaRoutes(ctx),
    settingsRoutes(ctx),
    connectorRoutes(ctx),
    routineRoutes(ctx),
    skillRoutes(ctx),
    telegramRoutes(ctx),
    draftRoutes(ctx),
    actionRoutes(ctx),
    chatRoutes(ctx),
    organizerRoutes(ctx),
  ];

  async function route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const parts = url.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
    if (parts[0] !== "api") throw new HttpError(404, "Not found");
    const request: RouteRequest = { req, res, url, method: req.method ?? "GET", parts, path: parts.slice(1).join("/") };

    if (await open(request)) return;

    if (deps.authToken && !safeTokenEqual(deps.authToken, bearerToken(req.headers.authorization))) {
      throw new HttpError(401, "Missing or invalid dashboard token");
    }

    for (const area of areas) {
      if (await area(request)) return;
    }
    throw new HttpError(404, "Not found");
  }

  const handler: http.RequestListener = (req, res) => {
    // Cada respuesta lleva su id: un error interno se busca en el registro por ese id.
    const requestId = crypto.randomUUID();
    res.setHeader("X-Request-Id", requestId);
    setSecurityHeaders(res);
    route(req, res).catch((error: unknown) => {
      // Una respuesta en streaming ya mandó sus cabeceras: solo queda cerrarla.
      if (res.headersSent) {
        res.end();
        return;
      }
      const status = statusOf(error);
      if (status === undefined) {
        // Un error que nadie previó: el detalle queda en el registro, no en la respuesta.
        logError(logger, requestId, req, error);
        send(res, 500, { error: "Error interno del servidor", requestId });
      } else if (error instanceof z.ZodError) {
        send(res, 400, { error: "Invalid request", issues: error.issues });
      } else {
        send(res, status, { error: (error as Error).message });
      }
    });
  };
  return { handler, ctx };
}

function logError(logger: Logger, requestId: string, req: http.IncomingMessage, error: unknown): void {
  const path = (req.url ?? "/").split("?")[0];
  logger.error("unexpected error", { requestId, method: req.method, path, error });
}

export * from "./cv.js";
export * from "./llm.js";
export * from "./chat.js";
export * from "./persona.js";
export * from "./research.js";
export * from "./media.js";
export * from "./auth.js";
export * from "./public-media.js";
export * from "./voice.js";
export * from "./executor.js";
export * from "./telegram.js";
export * from "./telegram-access.js";
export * from "./telegram-voice.js";
export * from "./token-expiry.js";
export * from "./delivery-check.js";
