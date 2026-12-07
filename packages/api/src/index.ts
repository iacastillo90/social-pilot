import crypto from "node:crypto";
import http from "node:http";

import { z } from "zod";

import { createSettings, SettingsError } from "./settings.js";
import {
  ActionService,
  linkedinDraftPostInputSchema,
  loadConfig,
  PENDING_ACTION_STATUSES,
  QuotaExceededError,
  type ApprovalsStore,
  type CredentialsStore,
  type AuditLog,
  type DraftLog,
  type PendingAction,
  type PostPublisher,
  type QuotaStore,
} from "@social-pilot/core";

export type ApiDependencies = {
  approvalsStore: ApprovalsStore;
  auditLog: AuditLog;
  quotaStore: QuotaStore;
  draftLog: DraftLog;
  publisher?: PostPublisher | undefined;
  /** Arma el adapter en cada ejecución (credenciales guardadas o variables de entorno). */
  resolvePublisher?: (() => Promise<PostPublisher | undefined>) | undefined;
  /** Credenciales cifradas editables desde el dashboard. */
  credentials?: CredentialsStore | undefined;
  /** URL pública del dashboard (redirect de OAuth). */
  publicUrl?: string | undefined;
  /** Solo para tests: fetch hacia proveedores externos. */
  fetchFn?: typeof fetch | undefined;
  linkedinUrls?: { auth?: string; token?: string; api?: string } | undefined;
  /** Si se define, todas las rutas /api (salvo /api/health) exigen `Authorization: Bearer <token>`. */
  authToken?: string | undefined;
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const MAX_BODY_BYTES = 64 * 1024;

const decisionSchema = z
  .object({
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
    reviewer: z.string().min(1).max(100).optional(),
    reason: z.string().min(1).max(200).optional(),
    scheduledFor: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

const editSchema = z
  .object({
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
    reviewer: z.string().min(1).max(100).optional(),
    text: linkedinDraftPostInputSchema.shape.text,
    visibility: linkedinDraftPostInputSchema.shape.visibility,
  })
  .strict();

const statusSchema = z.enum(PENDING_ACTION_STATUSES).optional();
const draftKindSchema = z.enum(["message_reply", "profile_update"]).optional();

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const type = req.headers["content-type"] ?? "";
  // Exigir JSON evita que un formulario de otro sitio dispare una acción (CSRF).
  if (!type.startsWith("application/json")) {
    throw new HttpError(415, "Content-Type must be application/json");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) {
      throw new HttpError(413, "Request body too large");
    }
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf-8");
  if (raw.trim() === "") {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(data);
}

function effectiveStatus(action: PendingAction, now: Date): PendingAction["status"] {
  if ((action.status === "pending" || action.status === "approved") && new Date(action.expiresAt) < now) {
    return "expired";
  }
  return action.status;
}

function present(action: PendingAction, now = new Date()) {
  return { ...action, status: effectiveStatus(action, now) };
}

function tokensMatch(expected: string, header: string | undefined): boolean {
  const given = header?.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * API HTTP del dashboard. Expone lectura del estado y las decisiones humanas
 * (aprobar, rechazar, ejecutar) sobre las mismas reglas que el servidor MCP.
 */
export function createApiHandler(deps: ApiDependencies): http.RequestListener {
  const service = new ActionService({
    approvalsStore: deps.approvalsStore,
    auditLog: deps.auditLog,
    quotaStore: deps.quotaStore,
    draftLog: deps.draftLog,
    publisher: deps.publisher,
    resolvePublisher: deps.resolvePublisher,
  });

  const settings = deps.credentials
    ? createSettings({
        credentials: deps.credentials,
        publicUrl: deps.publicUrl ?? "http://localhost:8090",
        ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}),
        ...(deps.linkedinUrls?.auth ? { linkedinAuthUrl: deps.linkedinUrls.auth } : {}),
        ...(deps.linkedinUrls?.token ? { linkedinTokenUrl: deps.linkedinUrls.token } : {}),
        ...(deps.linkedinUrls?.api ? { linkedinApiUrl: deps.linkedinUrls.api } : {}),
      })
    : undefined;

  const publishingEnabled = async () => Boolean(await service.getPublisher().catch(() => undefined));
  const assistantConfigured = async () =>
    Boolean((await deps.credentials?.readMasked().catch(() => undefined))?.llm.provider?.set);

  async function route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const method = req.method ?? "GET";
    const parts = url.pathname.replace(/\/+$/, "").split("/").filter(Boolean);

    if (parts[0] !== "api") {
      throw new HttpError(404, "Not found");
    }

    if (url.pathname === "/api/health") {
      send(res, 200, { ok: true });
      return;
    }

    // Vuelta desde LinkedIn: es una navegación del navegador, sin cabecera de
    // autorización. La protege el parámetro state de un solo uso.
    if (method === "GET" && url.pathname === "/api/oauth/linkedin/callback") {
      if (!settings) throw new HttpError(404, "Not found");
      const location = await settings.finishLinkedinOAuth(url);
      res.writeHead(302, { Location: location, "Cache-Control": "no-store" });
      res.end();
      return;
    }

    if (deps.authToken && !tokensMatch(deps.authToken, req.headers.authorization)) {
      throw new HttpError(401, "Missing or invalid dashboard token");
    }

    const key = `${method} /${parts.slice(1, 2).join("/")}`;

    if (key === "GET /config") {
      const config = loadConfig();
      send(res, 200, {
        timezone: config.timezone,
        actionTtlMinutes: config.actionTtlMinutes,
        publishingEnabled: await publishingEnabled(),
        assistantConfigured: await assistantConfigured(),
        authRequired: Boolean(deps.authToken),
      });
      return;
    }

    if (key === "GET /overview") {
      const now = new Date();
      const [actions, quota, audit, drafts] = await Promise.all([
        deps.approvalsStore.list(),
        deps.quotaStore.status(),
        deps.auditLog.readAll(),
        deps.draftLog.list(),
      ]);
      const counts: Record<string, number> = {};
      for (const a of actions) {
        const s = effectiveStatus(a, now);
        counts[s] = (counts[s] ?? 0) + 1;
      }
      send(res, 200, {
        counts,
        quota,
        publishingEnabled: await publishingEnabled(),
        conversations: drafts.filter((d) => d.kind === "message_reply").length,
        profileChanges: drafts.filter((d) => d.kind === "profile_update").length,
        openDrafts: drafts.filter((d) => !d.doneAt).length,
        recentAudit: audit.slice(-8).reverse(),
      });
      return;
    }

    if (parts[1] === "settings" || parts[1] === "oauth") {
      if (!settings) throw new HttpError(404, "Not found");
      const path = parts.slice(1).join("/");
      if (method === "GET" && path === "settings") return send(res, 200, await settings.view());
      if (method === "PUT" && path === "settings/llm") return send(res, 200, await settings.updateLlm(await readJson(req)));
      if (method === "POST" && path === "settings/llm/test") {
        await readJson(req);
        return send(res, 200, await settings.testLlm());
      }
      if (method === "PUT" && parts[2] === "networks" && parts[3] && parts.length === 4) {
        return send(res, 200, await settings.updateNetwork(parts[3], await readJson(req)));
      }
      if (method === "POST" && parts[2] === "networks" && parts[3] && parts[4] === "test") {
        await readJson(req);
        return send(res, 200, await settings.testNetwork(parts[3]));
      }
      if (method === "POST" && path === "oauth/linkedin/start") {
        await readJson(req);
        return send(res, 200, await settings.startLinkedinOAuth());
      }
      throw new HttpError(404, "Not found");
    }

    if (key === "GET /quota") {
      send(res, 200, await deps.quotaStore.status());
      return;
    }

    if (key === "GET /audit") {
      const events = await deps.auditLog.readAll();
      send(res, 200, { events: [...events].reverse() });
      return;
    }

    if (key === "GET /drafts") {
      const kind = draftKindSchema.parse(url.searchParams.get("kind") ?? undefined);
      const drafts = await deps.draftLog.list(kind);
      send(res, 200, { drafts: [...drafts].reverse() });
      return;
    }

    if (method === "POST" && parts[1] === "drafts" && parts[2] && (parts[3] === "done" || parts[3] === "undone") && parts.length === 4) {
      // El humano marca que ya aplicó a mano (o deshace). No llama a LinkedIn.
      await readJson(req);
      try {
        send(res, 200, await deps.draftLog.setDone(parts[2], parts[3] === "done"));
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Draft not found")) throw new HttpError(404, error.message);
        throw error;
      }
      return;
    }

    if (key === "POST /posts") {
      // Crea un borrador pendiente desde el dashboard. No aprueba nada.
      const body = linkedinDraftPostInputSchema.parse(await readJson(req));
      const action = await service.draftPost(body);
      send(res, 201, present(action));
      return;
    }

    if (parts[1] === "actions") {
      const id = parts[2];
      const verb = parts[3];

      if (method === "GET" && !id) {
        const status = statusSchema.parse(url.searchParams.get("status") ?? undefined);
        const now = new Date();
        const actions = (await deps.approvalsStore.list())
          .map((a) => present(a, now))
          .filter((a) => !status || a.status === status)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        send(res, 200, { actions });
        return;
      }

      if (method === "GET" && id && !verb) {
        const action = await deps.approvalsStore.get(id);
        if (!action) throw new HttpError(404, `Action not found: ${id}`);
        send(res, 200, present(action));
        return;
      }

      if (method === "POST" && id && (verb === "approve" || verb === "reject")) {
        const body = decisionSchema.parse(await readJson(req));
        const by = `${body.reviewer ?? "sin nombre"} (dashboard)`;
        if (verb === "reject" && body.scheduledFor) throw new HttpError(400, "scheduledFor only applies to approve");
        if (body.scheduledFor && new Date(body.scheduledFor).getTime() > Date.now() + 30 * 864e5) {
          throw new HttpError(400, "scheduledFor must be within 30 days");
        }
        const options = {
          by,
          expectedHash: body.payloadHash,
          ...(body.reason ? { reason: body.reason } : {}),
          ...(body.scheduledFor ? { scheduledFor: body.scheduledFor } : {}),
        };
        const action = verb === "approve" ? await service.approve(id, options) : await service.reject(id, options);
        send(res, 200, present(action));
        return;
      }

      if (method === "PUT" && id && !verb) {
        // Corrección humana del texto: la acción sigue pendiente con un hash nuevo.
        const body = editSchema.parse(await readJson(req));
        const by = `${body.reviewer ?? "sin nombre"} (dashboard)`;
        const action = await service.editPost(
          id,
          { text: body.text, visibility: body.visibility },
          { by, expectedHash: body.payloadHash },
        );
        send(res, 200, present(action));
        return;
      }

      if (method === "POST" && id && verb === "unschedule") {
        await readJson(req);
        send(res, 200, present(await deps.approvalsStore.unschedule(id)));
        return;
      }

      if (method === "POST" && id && verb === "execute") {
        await readJson(req);
        const action = await service.execute(id, "dashboard");
        send(res, 200, present(action));
        return;
      }
    }

    throw new HttpError(404, "Not found");
  }

  return (req, res) => {
    route(req, res).catch((error: unknown) => {
      if (error instanceof HttpError || error instanceof SettingsError) {
        send(res, error.status, { error: error.message });
      } else if (error instanceof z.ZodError) {
        send(res, 400, { error: "Invalid request", issues: error.issues });
      } else if (error instanceof QuotaExceededError) {
        send(res, 429, { error: error.message });
      } else if (error instanceof Error && /^Action not found/.test(error.message)) {
        send(res, 404, { error: error.message });
      } else if (error instanceof Error && /^Cannot /.test(error.message)) {
        send(res, 409, { error: error.message });
      } else {
        const message = error instanceof Error ? error.message : String(error);
        send(res, 502, { error: message });
      }
    });
  };
}

export function createApiServer(deps: ApiDependencies): http.Server {
  return http.createServer(createApiHandler(deps));
}
