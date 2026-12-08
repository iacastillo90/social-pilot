import crypto from "node:crypto";
import http from "node:http";

import { z } from "zod";

import { createSettings, SettingsError } from "./settings.js";
import { CvExtractionError, extractCvText, type CvExtractors } from "./cv.js";
import { createLlmClient, LlmError, type LlmClient } from "./llm.js";
import { createPersonaService, PersonaError } from "./persona.js";
import { assertPublicUrl, createResearcher, ResearchError, type ResearchDeps } from "./research.js";
import {
  MediaError,
  MAX_MEDIA_BYTES,
  MEDIA_KINDS,
  type MediaKind,
  type MediaStore,
} from "./media.js";
import {
  ActionService,
  compareProfile,
  FINDING_SOURCES,
  INSIGHT_KINDS,
  PersonaNotFoundError,
  linkedinDraftPostInputSchema,
  loadConfig,
  PENDING_ACTION_STATUSES,
  PROFILE_FIELDS,
  QuotaExceededError,
  splitProfileList,
  type ApprovalsStore,
  type CredentialsStore,
  type DesiredProfile,
  type DraftLog,
  type PendingAction,
  type PostPublisher,
  type Persona,
  type PersonaStore,
  type ProfileField,
  type ProfileFieldName,
  type ProfileStore,
  type QuotaStore,
  type AuditLog,
} from "@social-pilot/core";

export type ApiDependencies = {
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

const postImageId = z.string().min(1).max(200);

/** El dashboard envía el estado completo; incluye la imagen elegida (opcional). */
const postSchema = linkedinDraftPostInputSchema.extend({ imageMediaId: postImageId.optional() });

const editSchema = z
  .object({
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
    reviewer: z.string().min(1).max(100).optional(),
    text: linkedinDraftPostInputSchema.shape.text,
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

const researchSchema = z
  .object({
    urls: z.array(z.string().url()).min(1).max(10),
    consent: z.boolean(),
  })
  .strict();

const editorialSchema = z
  .object({
    themes: z.array(z.string().min(3).max(80)).min(1).max(10),
    count: z.number().int().min(1).max(10).default(5),
    tone: z.string().max(200).optional(),
    visibility: z.enum(["PUBLIC", "CONNECTIONS"]).default("PUBLIC"),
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
const draftKindSchema = z.enum(["message_reply", "profile_update"]).optional();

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
  maxBytes: number = MAX_MEDIA_BYTES,
): Promise<{ kind: MediaKind; filename: string; contentType: string; body: Buffer }> {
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

  /** Fetch y extrae texto simple de una URL pública. Lanza si falla o no es HTML/texto. */
  async function fetchPublicText(url: string): Promise<string> {
    // Mismo filtro que la investigación del perfil formal: nada de hosts locales o privados.
    try {
      assertPublicUrl(url);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : String(error));
    }
    const fetchFn = deps.fetchFn ?? fetch;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const resp = await fetchFn(url, {
        signal: controller.signal,
        headers: { "User-Agent": "social-pilot/1.0 (+https://github.com/iacastillo90/social-pilot)" },
      });
      if (!resp.ok) throw new HttpError(400, `Failed to fetch ${url}: ${resp.status}`);
      const contentType = resp.headers.get("content-type") ?? "";
      if (!contentType.includes("text/html") && !contentType.includes("text/plain")) {
        throw new HttpError(400, `Unsupported content type for ${url}: ${contentType}`);
      }
      const text = await resp.text();
      return text.slice(0, 50_000);
    } finally {
      clearTimeout(timeout);
    }
  }

  /** Extrae datos de perfil básicos de texto HTML/plano. Heurística simple y conservadora. */
  function extractProfileFromPublicText(text: string, sourceUrl: string): { data: Partial<Record<ProfileFieldName, string>>; sourceUrl: string } {
    const clean = text
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const data: Partial<Record<ProfileFieldName, string>> = {};
    const lines = clean.split(/\.|\n/).map((l) => l.trim()).filter((l) => l.length > 20);

    // Name: buscar "Nombre:" o primer nombre propio en el texto
    const nameMatch = clean.match(/(?:nombre|name)\s*[:|]\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)/i);
    if (nameMatch?.[1]) data.name = nameMatch[1].trim();

    // Headline: buscar "Cargo:", "Puesto:", "Role:", "Title:"
    const headlineMatch = clean.match(/(?:cargo|puesto|role|title|headline)\s*[:|]\s*(.+)/i);
    if (headlineMatch?.[1]) data.headline = headlineMatch[1].trim().slice(0, 220);

    // About: primer párrafo largo
    const aboutCandidate = lines.find((l) => l.length > 100);
    if (aboutCandidate) data.about = aboutCandidate.slice(0, 5000);

    // Location: buscar "Ubicación:", "Location:", "Ciudad:"
    const locMatch = clean.match(/(?:ubicación|location|ciudad|city)\s*[:|]\s*(.+)/i);
    if (locMatch?.[1]) data.location = locMatch[1].trim().slice(0, 120);

    // Skills: buscar "Habilidades:", "Skills:", "Stack:"
    const skillsMatch = clean.match(/(?:habilidades|skills|competencias|stack)\s*[:|]\s*(.+)/i);
    if (skillsMatch?.[1]) data.skills = skillsMatch[1].trim().slice(0, 2000);

    // Links: extraer URLs
    const urls = [...clean.matchAll(/https?:\/\/[^\s,;)]+/g)].map((m) => m[0]).slice(0, 5);
    if (urls.length > 0) data.links = urls.join(", ");

    // Experience: buscar "Experiencia:", "Experience:", "Work:"
    const expMatch = clean.match(/(?:experiencia|experience|work history)\s*[:|]\s*(.+)/i);
    if (expMatch?.[1]) data.experience = expMatch[1].trim().slice(0, 3000);

    // Topics: buscar "Temas:", "Intereses:", "Topics:", "Areas:"
    const topicsMatch = clean.match(/(?:temas|intereses|topics|areas de interés)\s*[:|]\s*(.+)/i);
    if (topicsMatch?.[1]) data.topics = topicsMatch[1].trim().slice(0, 1000);

    // Tone: buscar "Tono:", "Tone:", "Voz:", "Style:"
    const toneMatch = clean.match(/(?:tono|tone|voz|style)\s*[:|]\s*(.+)/i);
    if (toneMatch?.[1]) data.tone = toneMatch[1].trim().slice(0, 200);

    return { data, sourceUrl };
  }

  function generateEditorialSuggestions(
    profile: { desired: DesiredProfile; tone: ProfileField; topics: ProfileField },
    themes: string[],
    count: number,
    toneOverride: string | undefined,
    visibility: "PUBLIC" | "CONNECTIONS",
  ): Array<{ text: string; visibility: "PUBLIC" | "CONNECTIONS"; theme: string }> {
    const tone = (toneOverride ?? profile.tone.value ?? profile.desired.tone ?? "profesional cercano").trim();
    const currentTopics = splitProfileList(profile.topics.value);
    const desiredTopicsList = splitProfileList(profile.desired.topics);
    const allThemes = [...themes, ...currentTopics, ...desiredTopicsList].filter((t) => t.trim() !== "");
    const uniqueThemes = [...new Set(allThemes.map((t) => t.toLowerCase()))].map((t) => allThemes.find((a) => a.toLowerCase() === t)!);
    const hashtags = uniqueThemes.slice(0, 5).map((t) => `#${t.replace(/\s+/g, "")}`).join(" ");

    const templates: Array<(theme: string) => string> = [
      (theme) => `Comparto una reflexión sobre ${theme}: lo que aprendí esta semana y cómo lo aplico en mi día a día. ${hashtags}`,
      (theme) => `¿Sabías que ${theme}? Te cuento los 3 puntos clave que debes conocer. ${hashtags}`,
      (theme) => `Mi experiencia con ${theme}: desafíos, soluciones y lo que haría distinto la próxima vez. ${hashtags}`,
      (theme) => `Tendencias en ${theme}: lo que viene en los próximos meses y cómo prepararse. ${hashtags}`,
      (theme) => `Una pregunta sobre ${theme}: ¿cuál ha sido tu mayor reto? Comenta y debatimos. ${hashtags}`,
    ];

    const suggestions: Array<{ text: string; visibility: "PUBLIC" | "CONNECTIONS"; theme: string }> = [];
    for (let i = 0; i < count; i++) {
      const theme = uniqueThemes[i % uniqueThemes.length] ?? "tu área de expertise";
      const template = templates[i % templates.length];
      if (!template) continue;
      let text = template(theme);
      if (tone && !text.toLowerCase().includes(tone.toLowerCase())) {
        text = `${text} (${tone})`;
      }
      if (text.length > 2800) text = text.slice(0, 2797) + "…";
      suggestions.push({ text, visibility, theme });
    }
    return suggestions;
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
      });
      return;
    }

    if (method === "GET" && path === "overview") {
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

    if (method === "POST" && path === "profile/research") {
      if (!deps.profileStore) throw new HttpError(501, "Profile store not configured");
      const body = researchSchema.parse(await readJson(req));
      if (!body.consent) throw new HttpError(400, "Consent is required for public research");
      const results: Array<{ url: string; data: Partial<Record<ProfileFieldName, string>>; sourceUrl: string; error?: string }> = [];
      for (const url of body.urls) {
        try {
          const text = await fetchPublicText(url);
          const { data, sourceUrl } = extractProfileFromPublicText(text, url);
          results.push({ url, data, sourceUrl });
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          results.push({ url, data: {}, sourceUrl: url, error: msg });
        }
      }
      send(res, 200, { results });
      return;
    }

    if (method === "POST" && path === "editorial/suggest") {
      if (!deps.profileStore) throw new HttpError(501, "Profile store not configured");
      const body = editorialSchema.parse(await readJson(req));
      const profile = await deps.profileStore.get();
      const suggestions = generateEditorialSuggestions(profile, body.themes, body.count, body.tone, body.visibility);
      send(res, 200, { suggestions });
      return;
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
      const events = await deps.auditLog.readAll();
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
      try {
        send(res, 200, await deps.draftLog.setDone(parts[2], parts[3] === "done"));
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Draft not found")) throw new HttpError(404, error.message);
        throw error;
      }
      return;
    }

    if (method === "POST" && path === "posts") {
      const body = postSchema.parse(await readJson(req));
      await assertPostImage(body.imageMediaId);
      const action = await service.draftPost({
        text: body.text,
        visibility: body.visibility,
        ...(body.imageMediaId ? { imageMediaId: body.imageMediaId } : {}),
      });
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
    route(req, res).catch((error: unknown) => {
      if (error instanceof HttpError || error instanceof SettingsError) {
        send(res, error.status, { error: error.message });
      } else if (error instanceof MediaError) {
        send(res, error.status, { error: error.message });
      } else if (error instanceof LlmError || error instanceof PersonaError) {
        send(res, error.status, { error: error.message });
      } else if (error instanceof ResearchError) {
        send(res, 400, { error: error.message });
      } else if (error instanceof PersonaNotFoundError) {
        send(res, 404, { error: error.message });
      } else if (error instanceof CvExtractionError) {
        send(res, 422, { error: error.message });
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

export * from "./cv.js";
export * from "./llm.js";
export * from "./persona.js";
export * from "./research.js";
export * from "./media.js";
