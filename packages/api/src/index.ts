import crypto from "node:crypto";
import http from "node:http";

import { z } from "zod";

import { createSettings, SettingsError } from "./settings.js";
import { CvExtractionError, extractCvText, type CvExtractors } from "./cv.js";
import {
  Assistant,
  ConversationNotFoundError,
  type ConversationRepository,
  type ToolProvider,
} from "@social-pilot/assistant";
import { createInProcessToolProvider } from "@social-pilot/mcp-server";

import { chatRequestSchema, presentConversation, streamChatTurn } from "./chat.js";
import type { VoiceSessionIssuer } from "./voice.js";
import { createLlmClient, LlmError, type LlmClient } from "./llm.js";
import { createPersonaService, PersonaError } from "./persona.js";
import { createResearcher, ResearchError, type ResearchDeps } from "./research.js";
import {
  MediaError,
  MAX_VIDEO_BYTES,
  MEDIA_KINDS,
  type MediaKind,
  type MediaStore,
} from "./media.js";
import {
  ActionService,
  bearerToken,
  ConflictError,
  NotFoundError,
  PublishError,
  ValidationError,
  compareProfile,
  FINDING_SOURCES,
  INSIGHT_KINDS,
  PlannerInputError,
  PlannerNotFoundError,
  POST_NETWORKS,
  PostRuleError,
  networkOf,
  type NetworkPublisher,
  type SocialNetwork,
  WebError,
  linkedinDraftPostInputSchema,
  loadConfig,
  PENDING_ACTION_STATUSES,
  PROFILE_FIELDS,
  QuotaExceededError,
  safeTokenEqual,
  type ApprovalsStore,
  type CredentialsStore,
  type DesiredProfile,
  type DraftLog,
  type PendingAction,
  type PostPublisher,
  type Persona,
  type PersonaStore,
  type ProfileStore,
  type QuotaStore,
  type AuditLog,
  type Planner,
  type DeviceRegistry,
  DeviceInputError,
  checkReadiness,
  createLogger,
  probeStorage,
  type Logger,
} from "@social-pilot/core";

import { plannerRoute } from "./planner-routes.js";
import { verifyPublicMediaSignature } from "./public-media.js";

export type ApiDependencies = {
  /** Registro en JSON; por defecto uno nuevo con servicio "api". */
  logger?: Logger | undefined;
  /** Carpeta de datos que /api/ready prueba con una escritura. Sin ella se prueba la lectura de acciones. */
  storageDir?: string | undefined;
  approvalsStore: ApprovalsStore;
  auditLog: AuditLog;
  quotaStore: QuotaStore;
  draftLog: DraftLog;
  mediaStore?: MediaStore | undefined;
  profileStore?: ProfileStore | undefined;
  cvExtractors?: CvExtractors | undefined;
  /** Perfil formal (Fase 2): CV, información pública, síntesis y plan editorial. */
  personaStore?: PersonaStore | undefined;
  /** LLM a usar; por defecto el configurado en Ajustes > Asistente. */
  llm?: LlmClient | undefined;
  /** Solo para tests: URLs de las APIs públicas y hosts locales permitidos. */
  research?: Omit<ResearchDeps, "fetchFn"> | undefined;
  publisher?: PostPublisher | undefined;
  /** Arma el adapter en cada ejecución (credenciales guardadas o variables de entorno). */
  resolvePublisher?: (() => Promise<PostPublisher | undefined>) | undefined;
  /** Publicadores de Facebook, Instagram, TikTok y WhatsApp (credenciales guardadas o variables de entorno). */
  resolveNetworkPublisher?: ((network: Exclude<SocialNetwork, "linkedin">) => Promise<NetworkPublisher | undefined>) | undefined;
  /** Clave que firma los enlaces temporales de imágenes para Instagram. Sin ella, /api/public-media responde 404. */
  publicMediaSecret?: Buffer | undefined;
  /** Credenciales cifradas editables desde el dashboard. */
  credentials?: CredentialsStore | undefined;
  /** URL pública del dashboard (redirect de OAuth). */
  publicUrl?: string | undefined;
  /** Solo para tests: fetch hacia proveedores externos. */
  fetchFn?: typeof fetch | undefined;
  linkedinUrls?: { auth?: string; token?: string; api?: string } | undefined;
  /** Si se define, todas las rutas /api (salvo /api/health y /api/ready) exigen `Authorization: Bearer <token>`. */
  authToken?: string | undefined;
  /** Conversaciones del chat (y de la voz). Sin esto, las rutas del chat responden 501. */
  conversations?: ConversationRepository | undefined;
  /** Herramientas del asistente; por defecto las del servidor MCP, en el mismo proceso. */
  assistantTools?: ToolProvider | undefined;
  /** Zona horaria del prompt del asistente. */
  timeZone?: string | undefined;
  /**
   * Organizador personal (tareas, notas, recordatorios, agenda, memoria y la
   * política de herramientas de Ajustes). Lo comparten la API, el MCP y la voz.
   * Sin esto, las rutas /api/planner, /api/notifications y /api/assistant/policy responden 501.
   */
  planner?: Planner | undefined;
  /** Dispositivos de voz con token propio. Sin esto, /api/devices responde 501. */
  devices?: DeviceRegistry | undefined;
  /** Emite pases para el WebSocket de voz. Sin esto, POST /api/voice/session responde 501. */
  voiceSessions?: VoiceSessionIssuer | undefined;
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

/**
 * Cabecera propia que exige toda subida multipart. Un formulario HTML de otra
 * web puede mandar multipart sin preflight CORS, pero no una cabecera propia:
 * así una página ajena no puede subir archivos aunque la API no tenga token.
 */
export const CLIENT_HEADER = "x-social-pilot-client";

const decisionSchema = z
  .object({
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
    reviewer: z.string().min(1).max(100).optional(),
    reason: z.string().min(1).max(200).optional(),
    scheduledFor: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

const postImageId = z.string().min(1).max(200);

/**
 * El dashboard envía el estado completo: red (LinkedIn si falta), texto, imagen
 * o video. El largo por red y qué medio exige cada una lo valida el servicio.
 */
const postSchema = z
  .object({
    network: z.enum(POST_NETWORKS).optional(),
    text: z.string().min(1).max(5000),
    visibility: linkedinDraftPostInputSchema.shape.visibility,
    imageMediaId: postImageId.optional(),
    videoMediaId: postImageId.optional(),
  })
  .strict();

const networkFilterSchema = z.enum([...POST_NETWORKS, "whatsapp"]).optional();

const messageSchema = z
  .object({
    to: z.string().min(8).max(20),
    text: z.string().min(1).max(4096),
  })
  .strict();

const editSchema = z
  .object({
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
    reviewer: z.string().min(1).max(100).optional(),
    text: z.string().min(1).max(5000),
    visibility: linkedinDraftPostInputSchema.shape.visibility,
    /** Clave ausente: conserva la imagen; null: la quita; string: la reemplaza. */
    imageMediaId: postImageId.nullable().optional(),
  })
  .strict();

/** MIME aceptados por la Images API de LinkedIn (no acepta webp). */
const PUBLISHABLE_IMAGE_TYPES = ["image/jpeg", "image/png"];

const profileUpdateSchema = z
  .object({
    name: z.string().max(120).optional(),
    headline: z.string().max(220).optional(),
    about: z.string().max(5000).optional(),
    location: z.string().max(120).optional(),
    skills: z.string().max(2000).optional(),
    links: z.string().max(1000).optional(),
  })
  .strict();

const desiredProfileSchema = z
  .object({
    headline: z.string().max(220).optional(),
    about: z.string().max(5000).optional(),
    location: z.string().max(120).optional(),
    skills: z.string().max(2000).optional(),
    roles: z.string().max(1000).optional(),
    experience: z.string().max(3000).optional(),
    topics: z.string().max(1000).optional(),
    tone: z.string().max(200).optional(),
  })
  .strict();

const personaSourcesSchema = z
  .object({
    consent: z.boolean().optional(),
    github: z.string().max(100).optional(),
    devto: z.string().max(100).optional(),
    wikipedia: z.string().max(200).optional(),
    urls: z.array(z.string().max(500)).max(10).optional(),
  })
  .strict();

const manualFindingSchema = z
  .object({
    title: z.string().min(1).max(300),
    text: z.string().min(1).max(4000),
    url: z.union([z.string().url().max(1000), z.literal("")]).optional(),
  })
  .strict();

const insightCreateSchema = z.object({ kind: z.enum(INSIGHT_KINDS), text: z.string().min(1).max(2000) }).strict();
const insightUpdateSchema = z.object({ text: z.string().min(1).max(2000) }).strict();

const planSchema = z
  .object({
    topics: z.array(z.string().max(120)).max(20).optional(),
    postsPerWeek: z.number().int().min(0).max(14).optional(),
    tone: z.string().max(500).optional(),
    audience: z.string().max(500).optional(),
    language: z.string().max(20).optional(),
  })
  .strict();

const generateDraftsSchema = z
  .object({ count: z.number().int().min(1).max(5).optional(), topic: z.string().min(1).max(120).optional() })
  .strict();

const statusSchema = z.enum(PENDING_ACTION_STATUSES).optional();
const deviceNameSchema = z.object({ name: z.string().trim().min(1).max(80) }).strict();
const draftKindSchema = z.enum(["message_reply", "profile_update"]).optional();
/** Eventos del registro que devuelve GET /api/audit (los más nuevos). */
const auditLimitSchema = z.coerce.number().int().min(1).max(5000).default(500);

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const type = req.headers["content-type"] ?? "";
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

async function readMultipart(
  req: http.IncomingMessage,
  maxBytes: number = MAX_VIDEO_BYTES + 64 * 1024,
): Promise<{ kind: MediaKind; filename: string; contentType: string; body: Buffer }> {
  if (!req.headers[CLIENT_HEADER]) {
    throw new HttpError(403, `Missing ${CLIENT_HEADER} header`);
  }
  const type = req.headers["content-type"] ?? "";
  if (!type.startsWith("multipart/form-data")) {
    throw new HttpError(415, "Content-Type must be multipart/form-data");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) {
      throw new HttpError(413, "Request body too large");
    }
    chunks.push(chunk as Buffer);
  }
  const bodyBuffer = Buffer.concat(chunks);
  try {
    const res = new Response(bodyBuffer, { headers: { "content-type": type } });
    const form = await res.formData();
    const kindRaw = form.get("kind");
    const file = form.get("file");

    if (typeof kindRaw !== "string" || kindRaw.trim() === "") {
      throw new HttpError(400, "Missing or invalid 'kind' field in form data");
    }
    const kind = kindRaw.trim() as MediaKind;
    if (!MEDIA_KINDS.includes(kind)) {
      throw new HttpError(400, `Unsupported media kind: ${kindRaw}`);
    }
    if (!file || typeof file === "string") {
      throw new HttpError(400, "Missing file in form data");
    }

    const fileObj = file as unknown as { name: string; type: string; arrayBuffer: () => Promise<ArrayBuffer> };
    const arrayBuffer = await fileObj.arrayBuffer();
    return {
      kind,
      filename: fileObj.name || "file",
      contentType: fileObj.type || "application/octet-stream",
      body: Buffer.from(arrayBuffer),
    };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, `Failed to parse form data: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function channelParam(url: URL): "chat" | "voice" | undefined {
  const channel = url.searchParams.get("channel");
  if (channel === null) return undefined;
  if (channel === "chat" || channel === "voice") return channel;
  throw new HttpError(400, "channel must be chat or voice");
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

/** La acción como la ve el dashboard: estado efectivo (vencida) y red de destino. */
function present(action: PendingAction, now = new Date()) {
  return { ...action, status: effectiveStatus(action, now), network: networkOf(action) };
}

function narrowProfileUpdate(body: unknown): Partial<Record<typeof PROFILE_FIELDS[number], string>> {
  const raw = body as Record<string, unknown>;
  const out: Partial<Record<typeof PROFILE_FIELDS[number], string>> = {};
  for (const field of PROFILE_FIELDS) {
    const value = raw[field];
    if (typeof value === "string") out[field] = value;
  }
  return out;
}

function narrowDesiredProfile(body: unknown): Partial<Omit<DesiredProfile, "updatedAt">> {
  const raw = body as Record<string, unknown>;
  const out: Partial<Omit<DesiredProfile, "updatedAt">> = {};
  for (const key of ["headline", "about", "location", "skills", "roles"] as const) {
    const value = raw[key];
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

/** El perfil formal tal como lo ve el dashboard: sin el texto completo del CV. */
function presentPersona(persona: Persona) {
  const { cv, ...rest } = persona;
  return {
    ...rest,
    cv: cv ? { filename: cv.filename, importedAt: cv.importedAt, chars: cv.text.length } : null,
    findingSources: FINDING_SOURCES,
  };
}

/**
 * Envuelve un publisher para que resuelva `imageMediaId` contra el almacén de
 * medios antes de publicar. Así el payload aprobado solo guarda una referencia
 * opaca y los bytes se leen en el momento de ejecutar.
 */
export function withMediaImages(publisher: PostPublisher, mediaStore: MediaStore): PostPublisher {
  return {
    async publishPost(payload) {
      if (!payload.imageMediaId) {
        return publisher.publishPost(payload);
      }
      const { asset, body } = await mediaStore.read(payload.imageMediaId);
      if (asset.kind !== "post_image") {
        throw new Error("The referenced media is not a post_image and cannot be published");
      }
      if (!PUBLISHABLE_IMAGE_TYPES.includes(asset.contentType)) {
        throw new Error(`LinkedIn only publishes JPEG or PNG images, not ${asset.contentType}`);
      }
      return publisher.publishPost({ ...payload, image: { bytes: body, contentType: asset.contentType } });
    },
  };
}

/**
 * API HTTP del dashboard. Expone lectura del estado y las decisiones humanas
 * (aprobar, rechazar, ejecutar) sobre las mismas reglas que el servidor MCP.
 */
export function createApiHandler(deps: ApiDependencies): http.RequestListener {
  const logger = deps.logger ?? createLogger({ service: "api" });
  const wrapPublisher = (publisher: PostPublisher | undefined): PostPublisher | undefined =>
    publisher && deps.mediaStore ? withMediaImages(publisher, deps.mediaStore) : publisher;

  const service = new ActionService({
    approvalsStore: deps.approvalsStore,
    auditLog: deps.auditLog,
    quotaStore: deps.quotaStore,
    draftLog: deps.draftLog,
    ...(deps.publisher ? { publisher: wrapPublisher(deps.publisher) } : {}),
    ...(deps.resolvePublisher
      ? {
          resolvePublisher: async () => {
            const publisher = await deps.resolvePublisher?.();
            return publisher ? wrapPublisher(publisher) : undefined;
          },
        }
      : {}),
    ...(deps.resolveNetworkPublisher ? { resolveNetworkPublisher: deps.resolveNetworkPublisher } : {}),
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

  const llm: LlmClient | undefined =
    deps.llm ?? (deps.credentials ? createLlmClient({ credentials: deps.credentials, ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}) }) : undefined);
  const researcher = createResearcher({ ...(deps.research ?? {}), ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}) });
  const personaService =
    deps.personaStore && llm
      ? createPersonaService({
          personaStore: deps.personaStore,
          profileStore: deps.profileStore,
          llm,
          service,
          approvalsStore: deps.approvalsStore,
          quotaStore: deps.quotaStore,
        })
      : undefined;

  const assistant =
    llm && deps.conversations
      ? new Assistant({
          llm,
          repository: deps.conversations,
          tools:
            deps.assistantTools ??
            (createInProcessToolProvider({
              approvalsStore: deps.approvalsStore,
              auditLog: deps.auditLog,
              quotaStore: deps.quotaStore,
              draftLog: deps.draftLog,
              personaStore: deps.personaStore,
              planner: deps.planner,
              resolvePublisher: () => service.getPublisher(),
              resolveNetworkPublisher: deps.resolveNetworkPublisher,
            }) as ToolProvider),
          ...(deps.planner ? { planner: deps.planner } : {}),
          ...(deps.timeZone ? { timeZone: deps.timeZone } : {}),
        })
      : undefined;

  function requireChat(): { assistant: Assistant; conversations: ConversationRepository } {
    if (!assistant || !deps.conversations) throw new HttpError(501, "Chat not configured");
    return { assistant, conversations: deps.conversations };
  }

  /** Una publicación solo puede referenciar un `post_image` ya subido y de tipo publicable. */
  async function assertPostImage(imageMediaId: string | null | undefined): Promise<void> {
    if (typeof imageMediaId !== "string") return;
    if (!deps.mediaStore) throw new HttpError(501, "Media store not configured");
    const asset = await deps.mediaStore.get(imageMediaId);
    if (!asset) throw new HttpError(400, `Unknown imageMediaId: ${imageMediaId}`);
    if (asset.kind !== "post_image") throw new HttpError(400, "imageMediaId must reference a post_image asset");
    if (!PUBLISHABLE_IMAGE_TYPES.includes(asset.contentType)) {
      throw new HttpError(415, "LinkedIn only publishes JPEG or PNG images");
    }
  }

  /** Un video de publicación tiene que ser un `post_video` ya subido. */
  async function assertPostVideo(videoMediaId: string | undefined): Promise<void> {
    if (!videoMediaId) return;
    if (!deps.mediaStore) throw new HttpError(501, "Media store not configured");
    const asset = await deps.mediaStore.get(videoMediaId);
    if (!asset) throw new HttpError(400, `Unknown videoMediaId: ${videoMediaId}`);
    if (asset.kind !== "post_video") throw new HttpError(400, "videoMediaId must reference a post_video asset");
  }

  /** Qué redes, además de LinkedIn, tienen credenciales para ejecutar. */
  async function connectedNetworks(): Promise<Record<Exclude<SocialNetwork, "linkedin">, boolean>> {
    const check = async (network: Exclude<SocialNetwork, "linkedin">) =>
      Boolean(await deps.resolveNetworkPublisher?.(network).catch(() => undefined));
    const [facebook, instagram, tiktok, whatsapp] = await Promise.all([
      check("facebook"),
      check("instagram"),
      check("tiktok"),
      check("whatsapp"),
    ]);
    return { facebook, instagram, tiktok, whatsapp };
  }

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

    // Listo para recibir tráfico: el almacenamiento lee y escribe. Sin token, como /health.
    if (url.pathname === "/api/ready") {
      const storageDir = deps.storageDir;
      const result = await checkReadiness(
        [
          { name: "actions", check: async () => void (await deps.approvalsStore.list()) },
          ...(storageDir ? [{ name: "storage", check: () => probeStorage(storageDir) }] : []),
        ],
        logger,
      );
      send(res, result.ok ? 200 : 503, result);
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

    // Imagen de una publicación para Instagram: la descarga Meta, sin cabecera de
    // autorización. La protege una firma HMAC de corta duración (ver public-media.ts).
    if (method === "GET" && parts[1] === "public-media" && parts[2] && parts.length === 3) {
      const id = parts[2];
      if (!deps.publicMediaSecret || !deps.mediaStore) throw new HttpError(404, "Not found");
      if (!verifyPublicMediaSignature(deps.publicMediaSecret, id, url.searchParams.get("exp"), url.searchParams.get("sig"))) {
        throw new HttpError(403, "Invalid or expired link");
      }
      const { asset, body } = await deps.mediaStore.read(id);
      if (asset.kind !== "post_image") throw new HttpError(404, "Not found");
      res.writeHead(200, {
        "Content-Type": asset.contentType,
        "Content-Length": body.length,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(body);
      return;
    }

    if (deps.authToken && !safeTokenEqual(deps.authToken, bearerToken(req.headers.authorization))) {
      throw new HttpError(401, "Missing or invalid dashboard token");
    }

    const path = parts.slice(1).join("/");

    if (method === "GET" && path === "config") {
      const config = loadConfig();
      send(res, 200, {
        timezone: config.timezone,
        actionTtlMinutes: config.actionTtlMinutes,
        publishingEnabled: await publishingEnabled(),
        assistantConfigured: await assistantConfigured(),
        authRequired: Boolean(deps.authToken),
        mediaMode: deps.mediaStore?.mode ?? "none",
        networks: await connectedNetworks(),
      });
      return;
    }

    if (method === "GET" && path === "overview") {
      const now = new Date();
      const [actions, quota, audit, drafts] = await Promise.all([
        deps.approvalsStore.list(),
        deps.quotaStore.status(),
        deps.auditLog.readRecent(8),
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
        recentAudit: [...audit].reverse(),
      });
      return;
    }

    /* ---------- Rutas de archivos (Media) ---------- */

    if (method === "POST" && path === "media") {
      if (!deps.mediaStore) throw new HttpError(501, "Media store not configured");
      const input = await readMultipart(req);
      const asset = await deps.mediaStore.save(input);
      send(res, 201, asset);
      return;
    }

    if (method === "GET" && path === "media") {
      if (!deps.mediaStore) throw new HttpError(501, "Media store not configured");
      const rawKind = url.searchParams.get("kind");
      const kind = rawKind && MEDIA_KINDS.includes(rawKind as MediaKind) ? (rawKind as MediaKind) : undefined;
      const assets = await deps.mediaStore.list(kind);
      send(res, 200, { assets, mode: deps.mediaStore.mode });
      return;
    }

    if (method === "GET" && parts[1] === "media" && parts[2] && parts.length === 3) {
      if (!deps.mediaStore) throw new HttpError(501, "Media store not configured");
      const { asset, body } = await deps.mediaStore.read(parts[2]);
      const safeFilename = asset.filename.replace(/["\r\n]/g, "");
      res.writeHead(200, {
        "Content-Type": asset.contentType,
        "Content-Length": body.length,
        "Content-Disposition": `inline; filename="${safeFilename}"`,
        "Cache-Control": "private, max-age=300",
        // Un archivo subido nunca se interpreta como página ni como script del panel.
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
      });
      res.end(body);
      return;
    }

    if (method === "DELETE" && parts[1] === "media" && parts[2] && parts.length === 3) {
      if (!deps.mediaStore) throw new HttpError(501, "Media store not configured");
      const removed = await deps.mediaStore.remove(parts[2]);
      if (!removed) throw new HttpError(404, "Media not found");
      send(res, 200, { ok: true });
      return;
    }

    /* ---------- Rutas de perfil ---------- */

    if (method === "GET" && path === "profile") {
      if (!deps.profileStore) throw new HttpError(501, "Profile store not configured");
      const profile = await deps.profileStore.get();
      const suggestions = compareProfile(profile);
      send(res, 200, { profile, suggestions });
      return;
    }

    if (method === "PUT" && path === "profile") {
      if (!deps.profileStore) throw new HttpError(501, "Profile store not configured");
      const rawBody = profileUpdateSchema.parse(await readJson(req));
      const body = narrowProfileUpdate(rawBody);
      const profile = await deps.profileStore.update(body, "manual");
      const suggestions = compareProfile(profile);
      send(res, 200, { profile, suggestions });
      return;
    }

    if (method === "PUT" && path === "profile/desired") {
      if (!deps.profileStore) throw new HttpError(501, "Profile store not configured");
      const rawBody = desiredProfileSchema.parse(await readJson(req));
      const body = narrowDesiredProfile(rawBody);
      const profile = await deps.profileStore.setDesired(body);
      const suggestions = compareProfile(profile);
      send(res, 200, { profile, suggestions });
      return;
    }

    if (method === "POST" && parts[1] === "profile" && parts[2] === "cv" && parts[3] && parts.length === 4) {
      if (!deps.profileStore || !deps.mediaStore) throw new HttpError(501, "Profile or media store not configured");
      await readJson(req);
      const { asset, body } = await deps.mediaStore.read(parts[3]);
      if (asset.kind !== "cv") throw new HttpError(400, "Media asset is not a CV");
      const text = await extractCvText(body, asset.contentType, deps.cvExtractors);
      const result = await deps.profileStore.importCv(text, { mediaId: asset.id, filename: asset.filename });
      await deps.personaStore?.setCv({ text, filename: asset.filename });
      const suggestions = compareProfile(result.profile);
      send(res, 200, { ...result, suggestions });
      return;
    }

    /* ---------- Perfil formal (Fase 2) ---------- */

    if (parts[1] === "persona") {
      const store = deps.personaStore;
      if (!store) throw new HttpError(501, "Persona store not configured");
      const sub = parts.slice(2);
      const reply = async (status = 200, extra: Record<string, unknown> = {}) =>
        send(res, status, { persona: presentPersona(await store.get()), ...extra });

      if (method === "GET" && sub.length === 0) return reply();

      if (method === "PUT" && sub[0] === "sources" && sub.length === 1) {
        const body = personaSourcesSchema.parse(await readJson(req));
        await store.setSources({
          ...(body.consent !== undefined ? { consent: body.consent } : {}),
          ...(body.github !== undefined ? { github: body.github } : {}),
          ...(body.devto !== undefined ? { devto: body.devto } : {}),
          ...(body.wikipedia !== undefined ? { wikipedia: body.wikipedia } : {}),
          ...(body.urls !== undefined ? { urls: body.urls } : {}),
        });
        return reply();
      }

      if (method === "POST" && sub[0] === "research" && sub.length === 1) {
        await readJson(req);
        const persona = await store.get();
        const result = await researcher.run(persona.sources);
        if (result.sources.length > 0) await store.replaceFindings(result.sources, result.findings);
        return reply(200, { found: result.findings.length, errors: result.errors });
      }

      if (method === "POST" && sub[0] === "findings" && sub.length === 1) {
        const body = manualFindingSchema.parse(await readJson(req));
        await store.addFinding({ source: "manual", title: body.title, text: body.text, url: body.url ?? "" });
        return reply(201);
      }

      if (method === "DELETE" && sub[0] === "findings" && sub[1] && sub.length === 2) {
        await store.removeFinding(sub[1]);
        return reply();
      }

      if (method === "DELETE" && sub[0] === "cv" && sub.length === 1) {
        await store.clearCv();
        return reply();
      }

      if (method === "POST" && sub[0] === "synthesize" && sub.length === 1) {
        await readJson(req);
        if (!personaService) throw new HttpError(400, "Configura el asistente (LLM) en Ajustes > Asistente.");
        const result = await personaService.synthesize();
        return send(res, 200, { persona: presentPersona(result.persona), added: result.added, discarded: result.discarded });
      }

      if (method === "POST" && sub[0] === "insights" && sub.length === 1) {
        const body = insightCreateSchema.parse(await readJson(req));
        await store.addInsight(body);
        return reply(201);
      }

      if (method === "PUT" && sub[0] === "insights" && sub[1] && sub.length === 2) {
        const body = insightUpdateSchema.parse(await readJson(req));
        await store.updateInsight(sub[1], body.text);
        return reply();
      }

      if (method === "DELETE" && sub[0] === "insights" && sub[1] && sub.length === 2) {
        await store.removeInsight(sub[1]);
        return reply();
      }

      if (method === "PUT" && sub[0] === "plan" && sub.length === 1) {
        const body = planSchema.parse(await readJson(req));
        await store.setPlan({
          ...(body.topics !== undefined ? { topics: body.topics } : {}),
          ...(body.postsPerWeek !== undefined ? { postsPerWeek: body.postsPerWeek } : {}),
          ...(body.tone !== undefined ? { tone: body.tone } : {}),
          ...(body.audience !== undefined ? { audience: body.audience } : {}),
          ...(body.language !== undefined ? { language: body.language } : {}),
        });
        return reply();
      }

      if (method === "POST" && sub[0] === "drafts" && sub.length === 1) {
        const body = generateDraftsSchema.parse(await readJson(req));
        if (!personaService) throw new HttpError(400, "Configura el asistente (LLM) en Ajustes > Asistente.");
        const result = await personaService.generateDrafts({ count: body.count ?? 1, topic: body.topic });
        return send(res, 201, { created: result.created.map((a) => present(a)), errors: result.errors });
      }

      throw new HttpError(404, "Not found");
    }

    if (parts[1] === "settings" || parts[1] === "oauth") {
      if (!settings) throw new HttpError(404, "Not found");
      const subPath = parts.slice(1).join("/");
      if (method === "GET" && subPath === "settings") return send(res, 200, await settings.view());
      if (method === "PUT" && subPath === "settings/llm") return send(res, 200, await settings.updateLlm(await readJson(req)));
      if (method === "POST" && subPath === "settings/llm/test") {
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
      if (method === "POST" && subPath === "oauth/linkedin/start") {
        await readJson(req);
        return send(res, 200, await settings.startLinkedinOAuth());
      }
      throw new HttpError(404, "Not found");
    }

    if (method === "GET" && path === "quota") {
      send(res, 200, await deps.quotaStore.status());
      return;
    }

    if (method === "GET" && path === "audit") {
      const limit = auditLimitSchema.parse(url.searchParams.get("limit") ?? undefined);
      const events = await deps.auditLog.readRecent(limit);
      send(res, 200, { events: [...events].reverse() });
      return;
    }

    if (method === "GET" && path === "drafts") {
      const kind = draftKindSchema.parse(url.searchParams.get("kind") ?? undefined);
      const drafts = await deps.draftLog.list(kind);
      send(res, 200, { drafts: [...drafts].reverse() });
      return;
    }

    if (method === "POST" && parts[1] === "drafts" && parts[2] && (parts[3] === "done" || parts[3] === "undone") && parts.length === 4) {
      await readJson(req);
      send(res, 200, await deps.draftLog.setDone(parts[2], parts[3] === "done"));
      return;
    }

    if (method === "POST" && path === "posts") {
      const body = postSchema.parse(await readJson(req));
      await assertPostImage(body.imageMediaId);
      await assertPostVideo(body.videoMediaId);
      const action = await service.draftPost({
        text: body.text,
        visibility: body.visibility,
        ...(body.network && body.network !== "linkedin" ? { network: body.network } : {}),
        ...(body.imageMediaId ? { imageMediaId: body.imageMediaId } : {}),
        ...(body.videoMediaId ? { videoMediaId: body.videoMediaId } : {}),
      });
      send(res, 201, present(action));
      return;
    }

    if (method === "POST" && path === "messages") {
      const body = messageSchema.parse(await readJson(req));
      send(res, 201, present(await service.draftMessage(body)));
      return;
    }

    if (method === "POST" && url.pathname === "/api/chat") {
      const chat = requireChat();
      const body = chatRequestSchema.parse(await readJson(req));
      await streamChatTurn(chat.assistant, chat.conversations, body, res);
      return;
    }

    if (parts[1] === "conversations") {
      const { conversations } = requireChat();
      if (method === "GET" && parts.length === 2) {
        const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50) || 50, 1), 200);
        send(res, 200, { conversations: await conversations.list({ limit, channel: channelParam(url) }) });
        return;
      }
      if (parts[2] && parts.length === 3 && method === "GET") {
        send(res, 200, presentConversation(await conversations.require(parts[2])));
        return;
      }
      if (parts[2] && parts.length === 3 && method === "DELETE") {
        if (!(await conversations.delete(parts[2]))) throw new ConversationNotFoundError(parts[2]);
        send(res, 200, { ok: true });
        return;
      }
    }

    if (method === "POST" && url.pathname === "/api/voice/session") {
      if (!deps.voiceSessions) throw new HttpError(501, "La voz no está configurada en esta API.");
      send(res, 200, await deps.voiceSessions());
      return;
    }

    if (parts[1] === "planner" || parts[1] === "notifications" || (parts[1] === "assistant" && parts[2] === "policy")) {
      if (!deps.planner) throw new HttpError(501, "El organizador no está configurado en esta API.");
      const result = await plannerRoute(deps.planner, method, parts, url.searchParams, () => readJson(req));
      if (result) {
        send(res, result.status, result.body);
        return;
      }
    }

    if (parts[1] === "devices" && parts.length <= 3) {
      if (!deps.devices) throw new HttpError(501, "El registro de dispositivos no está configurado en esta API.");
      const id = parts[2];
      if (method === "GET" && !id) {
        send(res, 200, { devices: await deps.devices.list() });
        return;
      }
      if (method === "POST" && !id) {
        const body = deviceNameSchema.parse(await readJson(req));
        send(res, 201, await deps.devices.create(body.name));
        return;
      }
      if (method === "PATCH" && id) {
        const body = deviceNameSchema.parse(await readJson(req));
        send(res, 200, await deps.devices.rename(id, body.name));
        return;
      }
      if (method === "DELETE" && id) {
        await deps.devices.remove(id);
        send(res, 200, { ok: true });
        return;
      }
    }

    if (method === "GET" && url.pathname === "/api/assistant/tools") {
      send(res, 200, { tools: await requireChat().assistant.describeTools() });
      return;
    }

    if (parts[1] === "actions") {
      const id = parts[2];
      const verb = parts[3];

      if (method === "GET" && !id) {
        const status = statusSchema.parse(url.searchParams.get("status") ?? undefined);
        const network = networkFilterSchema.parse(url.searchParams.get("network") ?? undefined);
        const now = new Date();
        const actions = (await deps.approvalsStore.list())
          .map((a) => present(a, now))
          .filter((a) => (!status || a.status === status) && (!network || a.network === network))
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
        const body = editSchema.parse(await readJson(req));
        const existing = await deps.approvalsStore.get(id);
        const currentImage = (existing?.payload as { imageMediaId?: string } | undefined)?.imageMediaId;
        const imageMediaId = body.imageMediaId === undefined ? currentImage : body.imageMediaId;
        await assertPostImage(imageMediaId);
        const by = `${body.reviewer ?? "sin nombre"} (dashboard)`;
        const action = await service.editPost(
          id,
          { text: body.text, visibility: body.visibility, imageMediaId: imageMediaId ?? null },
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
    // Cada respuesta lleva su id: un error interno se busca en el registro por ese id.
    const requestId = crypto.randomUUID();
    res.setHeader("X-Request-Id", requestId);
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
}

/** Código HTTP de un error conocido; undefined si no se esperaba. */
function statusOf(error: unknown): number | undefined {
  if (error instanceof HttpError || error instanceof SettingsError || error instanceof MediaError) return error.status;
  if (error instanceof LlmError || error instanceof PersonaError) return error.status;
  if (error instanceof z.ZodError) return 400;
  if (
    error instanceof PostRuleError ||
    error instanceof ValidationError ||
    error instanceof ResearchError ||
    error instanceof WebError ||
    error instanceof PlannerInputError ||
    error instanceof DeviceInputError
  ) {
    return 400;
  }
  if (error instanceof NotFoundError || error instanceof ConversationNotFoundError || error instanceof PlannerNotFoundError) return 404;
  if (error instanceof ConflictError) return 409;
  if (error instanceof CvExtractionError) return 422;
  if (error instanceof QuotaExceededError) return 429;
  if (error instanceof PublishError) return 502;
  return undefined;
}

function logError(logger: Logger, requestId: string, req: http.IncomingMessage, error: unknown): void {
  const path = (req.url ?? "/").split("?")[0];
  logger.error("unexpected error", { requestId, method: req.method, path, error });
}

export function createApiServer(deps: ApiDependencies): http.Server {
  return http.createServer(createApiHandler(deps));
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
export * from "./telegram.js";
