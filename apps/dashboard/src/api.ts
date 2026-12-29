import { readSseStream, type SseEvent } from "./sse";

export type ActionStatus = "pending" | "approved" | "rejected" | "executing" | "executed" | "failed" | "expired";
export type ActionType = "publish_post" | "send_message" | "message_reply" | "profile_update" | "connector_call";
export type SocialNetwork = "linkedin" | "facebook" | "instagram" | "tiktok" | "telegram" | "bluesky" | "whatsapp";

export type PostPayload = {
  text: string;
  visibility: "PUBLIC" | "CONNECTIONS";
  /** Id del `post_image` a publicar. `null` quita la imagen al editar. */
  imageMediaId?: string | null;
  /** Red de destino; sin ella es LinkedIn. */
  network?: Exclude<SocialNetwork, "whatsapp">;
  /** Id del `post_video` (TikTok). */
  videoMediaId?: string;
  /** Número de destino de un mensaje de WhatsApp. */
  to?: string;
};

/** Llamada a la herramienta de un conector MCP que espera aprobación. */
export type ConnectorCallPayload = {
  connector: string;
  connectorName: string;
  tool: string;
  args: Record<string, unknown>;
  /** Herramienta y argumentos tal como se aprueban; lo arma el servidor. */
  summary: string;
};

export type Action = {
  id: string;
  type: ActionType;
  /** Red de destino (la API la deduce del payload); null en una llamada a un conector. */
  network?: SocialNetwork | null;
  /** En `connector_call` además trae los campos de ConnectorCallPayload. */
  payload: PostPayload & Partial<ConnectorCallPayload>;
  payloadHash: string;
  status: ActionStatus;
  createdAt: string;
  expiresAt: string;
  approvedAt?: string;
  approvedBy?: string;
  rejectedAt?: string;
  rejectedBy?: string;
  rejectionReason?: string;
  editedAt?: string;
  editedBy?: string;
  scheduledFor?: string;
  /** Pidió aprobar y ejecutar; mientras siga así, está por salir. */
  executeRequestedAt?: string;
  executedAt?: string;
  result?: { postUrn?: string; externalId?: string; url?: string; text?: string } | null;
  /** TikTok procesa el video después de recibirlo; sin este dato, lo ejecutado está publicado. */
  delivery?: { state: "processing" | "published" | "rejected" | "unknown" };
  error?: string;
  /** Falló sin saber si llegó a salir. */
  uncertain?: boolean;
};

/** Permiso de una herramienta de un conector: la usa sola, pasa por la cola o no la ve. */
export type ConnectorDecision = "allow" | "approve" | "deny";

export type ConnectorStatus = {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  /** Solo herramientas de lectura: las que escriben quedan prohibidas. */
  readOnly?: boolean;
  /** ok: respondió; error: no se pudo conectar; off: apagado. */
  state: "ok" | "error" | "off";
  error?: string;
  token: { set: boolean; masked?: string };
  tools: { name: string; description: string; decision: ConnectorDecision; defaultDecision: ConnectorDecision; readOnly: boolean }[];
};

/** Una rutina tal como está en su YAML, con su próxima corrida y la última. */
export type Routine = {
  id: string;
  name: string;
  schedule: string;
  prompt: string;
  enabled: boolean;
  allowWrites: boolean;
  notify: boolean;
  nextRunAt: string | null;
  lastRun: RoutineRun | null;
  running: boolean;
  /** La rutina tal como está guardada, para editarla. */
  yaml: string;
};

export type RoutineRun = {
  id: string;
  kind: "routine" | "background";
  routineId?: string;
  title: string;
  trigger: "schedule" | "manual" | "assistant";
  status: "running" | "done" | "failed";
  startedAt: string;
  finishedAt?: string;
  output?: string;
  error?: string;
  conversationId?: string;
};

export type ProactivitySettings = {
  quietHours: { start: string; end: string } | null;
  review: { enabled: boolean; everyMinutes: number; lookaheadMinutes: number };
};

export type AuditEvent = {
  timestamp: string;
  actionId: string;
  actionType: ActionType;
  outcome: string;
  detail?: string;
  actor?: string;
  reason?: string;
};

export type Quota = {
  date: string;
  timezone: string;
  limits: Record<string, number>;
  used: Record<string, number>;
  remaining: Record<string, number>;
};

export type Draft =
  | {
      id: string;
      kind: "message_reply";
      createdAt: string;
      threadId: string;
      input: string;
      tone?: string;
      receivedMessage?: string;
      contactName?: string;
      draft: string;
      doneAt?: string;
    }
  | {
      id: string;
      kind: "profile_update";
      createdAt: string;
      section: "headline" | "about" | "experience";
      proposedText: string;
      rationale?: string;
      currentText?: string;
      draft: string;
      doneAt?: string;
    }
  | {
      id: string;
      kind: "whatsapp_link";
      createdAt: string;
      to?: string;
      contactName?: string;
      draft: string;
      doneAt?: string;
    };

export type WhatsAppDraft = Extract<Draft, { kind: "whatsapp_link" }>;

export type AppConfig = {
  timezone: string;
  actionTtlMinutes: number;
  publishingEnabled: boolean;
  assistantConfigured?: boolean;
  authRequired: boolean;
  mediaMode?: string;
  /** Redes además de LinkedIn con credenciales para publicar. */
  networks?: Partial<Record<Exclude<SocialNetwork, "linkedin">, boolean>>;
};

/* ---------- Media & Profile types ---------- */

export type MediaKind = "cv" | "profile_photo" | "post_image" | "post_video";

export type MediaAsset = {
  id: string;
  kind: MediaKind;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
  createdAt: string;
  backend: "file" | "minio";
};

export type MediaListResponse = { assets: MediaAsset[]; mode: string };

export type ProfileFieldName = "name" | "headline" | "about" | "location" | "skills" | "links" | "experience" | "topics" | "tone";

export type ProfileField = { value: string; source: string; updatedAt: string };

export type DesiredProfile = {
  headline: string;
  about: string;
  location: string;
  skills: string;
  roles: string;
  experience: string;
  topics: string;
  tone: string;
  updatedAt: string;
};

export type Profile = Record<ProfileFieldName, ProfileField> & {
  cv?: { mediaId: string; filename: string; importedAt: string; chars: number };
  desired: DesiredProfile;
  updatedAt: string;
};

export type ProfileSuggestion = {
  id: string;
  field: ProfileFieldName;
  label: string;
  severity: "missing" | "improve";
  before: string;
  after: string;
  reason: string;
};

export type ProfileResponse = { profile: Profile; suggestions: ProfileSuggestion[] };

export type CvImportResult = {
  profile: Profile;
  filled: ProfileFieldName[];
  skipped: ProfileFieldName[];
  extraction: { chars: number; fields: ProfileFieldName[] };
  suggestions: ProfileSuggestion[];
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Traduce los errores del backend (en inglés, porque también los lee el agente por MCP)
 * a un mensaje que el cliente entienda y que diga qué hacer.
 */
const ERRORS: [RegExp, string][] = [
  [/^Resultado incierto/i, "No sabemos si llegó a salir. Revisa en la red o en el conector antes de pedirla de nuevo: no se reintenta sola."],
  [/request is too old/i, "El servidor no estaba disponible cuando la aprobaste. Sigue aprobada: puedes ejecutarla ahora."],
  [/quota (reached|limit)/i, "Llegaste al límite diario de este tipo de acción. Podrás seguir mañana o subir el límite en la configuración."],
  [/has expired/i, "Esta publicación venció sin decidirse. Pídele al asistente que la vuelva a proponer."],
  [/hash does not match|integrity check failed/i, "El texto cambió después de que lo revisaste. Vuelve a leerlo antes de decidir."],
  [/not in "pending" status/i, "Esta publicación ya se decidió en otra pestaña. Actualiza la página."],
  [/A human must approve it first/i, "Primero tienes que aprobarla."],
  [/Connectors not configured/i, "Los conectores no están activos en este servidor."],
  [/Telegram not configured/i, "Telegram no está activo en este servidor."],
  [/Skills not configured/i, "Las habilidades no están activas en este servidor."],
  [/Routines not configured/i, "Las rutinas no están activas en este servidor: configura el asistente primero."],
  [/Only "approved" actions can be executed|not in "approved" status/i, "Solo se pueden publicar publicaciones aprobadas."],
  [/No adapter configured|Missing or empty OAuth access token/i, "LinkedIn no está conectado. Conéctalo en Configuración para publicar."],
  [/LinkedIn API error \(401\)|token refresh failed/i, "LinkedIn rechazó la conexión. Vuelve a conectar tu cuenta en Configuración."],
  [/LinkedIn API (error|request failed)/i, "LinkedIn no respondió bien. Inténtalo de nuevo en unos minutos."],
  [/Action not found/i, "No encontramos esta publicación. Puede que se haya borrado o vencido."],
  [/Missing or invalid dashboard token/i, "Tu sesión no es válida. Vuelve a ingresar el token del dashboard."],
  [/Failed to fetch|NetworkError|Load failed/i, "No hay conexión con el servidor. Revisa que Social Pilot esté encendido."],
];

export function humanError(message: string, status?: number): string {
  for (const [pattern, text] of ERRORS) if (pattern.test(message)) return text;
  if (status && status >= 500) return "El servidor tuvo un problema. Inténtalo de nuevo en unos minutos.";
  return message;
}

const STILL_RUNNING = "Está aprobada y todavía no sabemos cómo terminó. Mira el Calendario en unos minutos; no hace falta aprobarla de nuevo.";

const TOKEN_KEY = "social-pilot.token";

export function getToken(): string {
  return localStorage.getItem(TOKEN_KEY) ?? "";
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

/** La API exige esta cabecera en las subidas: una web ajena no puede mandarla sin CORS. */
export const CLIENT_HEADER = "X-Social-Pilot-Client";

export function requestHeaders(init: RequestInit = {}): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json", [CLIENT_HEADER]: "dashboard" };
  if (typeof init.body === "string") headers["Content-Type"] = "application/json";
  return headers;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = requestHeaders(init);
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(`/api${path}`, { ...init, headers });
  } catch (e) {
    throw new ApiError(0, humanError((e as Error).message));
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new ApiError(res.status, humanError(data.error ?? `Error ${res.status}`, res.status));
  }
  return data as T;
}

async function requestBlob(path: string, init: RequestInit = {}): Promise<Blob> {
  const headers: Record<string, string> = { Accept: "*/*" };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(`/api${path}`, { ...init, headers });
  } catch (e) {
    throw new ApiError(0, humanError((e as Error).message));
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, humanError(data.error ?? `Error ${res.status}`, res.status));
  }
  return res.blob();
}

export const api = {
  config: () => request<AppConfig>("/config"),
  actions: (status?: ActionStatus) =>
    request<{ actions: Action[] }>(`/actions${status ? `?status=${status}` : ""}`).then((r) => r.actions),
  audit: () => request<{ events: AuditEvent[] }>("/audit").then((r) => r.events),
  quota: () => request<Quota>("/quota"),
  drafts: (kind?: Draft["kind"]) =>
    request<{ drafts: Draft[] }>(`/drafts${kind ? `?kind=${kind}` : ""}`).then((r) => r.drafts),
  setDraftDone: (d: Draft, done: boolean) =>
    request<Draft>(`/drafts/${d.id}/${done ? "done" : "undone"}`, { method: "POST", body: "{}" }),
  edit: (a: Action, payload: PostPayload, reviewer?: string) =>
    request<Action>(`/actions/${a.id}`, {
      method: "PUT",
      body: JSON.stringify({ payloadHash: a.payloadHash, ...payload, ...(reviewer ? { reviewer } : {}) }),
    }),
  createPost: (payload: PostPayload) => request<Action>("/posts", { method: "POST", body: JSON.stringify(payload) }),
  /** Texto libre, o una plantilla aprobada en WhatsApp Manager si pasaron más de 24 h. */
  createMessage: (to: string, content: { text: string } | { template: WhatsAppTemplate }) =>
    request<Action>("/messages", { method: "POST", body: JSON.stringify({ to, ...content }) }),
  approve: (a: Action, reviewer?: string, scheduledFor?: string) =>
    request<Action>(`/actions/${a.id}/approve`, {
      method: "POST",
      body: JSON.stringify({
        payloadHash: a.payloadHash,
        ...(reviewer ? { reviewer } : {}),
        ...(scheduledFor ? { scheduledFor } : {}),
      }),
    }),
  /**
   * Aprobar y ejecutar en un solo pedido: si se corta la conexión, el servidor la
   * termina igual, una sola vez. Lanza con el motivo si no salió. No vale para WhatsApp.
   */
  approveAndRun: async (a: Action, reviewer?: string) => {
    const done = await request<Action>(`/actions/${a.id}/approve`, {
      method: "POST",
      body: JSON.stringify({ payloadHash: a.payloadHash, execute: true, ...(reviewer ? { reviewer } : {}) }),
    }).catch((error: unknown) => {
      throw error instanceof ApiError && error.status === 504 ? new Error(STILL_RUNNING) : error;
    });
    if (done.status === "executing") throw new Error(STILL_RUNNING);
    if (done.status !== "executed") throw new Error(humanError(done.error ?? "No se pudo ejecutar."));
    return done;
  },
  unschedule: (a: Action) => request<Action>(`/actions/${a.id}/unschedule`, { method: "POST", body: "{}" }),
  reject: (a: Action, reviewer?: string, reason?: string) =>
    request<Action>(`/actions/${a.id}/reject`, {
      method: "POST",
      body: JSON.stringify({ payloadHash: a.payloadHash, ...(reviewer ? { reviewer } : {}), ...(reason ? { reason } : {}) }),
    }),
  execute: (a: Action) => request<Action>(`/actions/${a.id}/execute`, { method: "POST", body: "{}" }),

  /* ---------- Media ---------- */
  media: {
    list: (kind?: MediaKind) =>
      request<MediaListResponse>(`/media${kind ? `?kind=${kind}` : ""}`),
    upload: (kind: MediaKind, file: File) => {
      const form = new FormData();
      form.set("kind", kind);
      form.set("file", file);
      return request<MediaAsset>("/media", { method: "POST", body: form });
    },
    remove: (id: string) => request<{ ok: boolean }>(`/media/${id}`, { method: "DELETE" }),
    blob: (id: string) => requestBlob(`/media/${id}`),
  },

  /* ---------- Asistente ---------- */
  chat: {
    list: () =>
      request<{ conversations: ConversationSummary[] }>("/conversations?limit=50").then((r) => r.conversations),
    get: (id: string) => request<ConversationView>(`/conversations/${encodeURIComponent(id)}`),
    remove: (id: string) => request<{ ok: boolean }>(`/conversations/${encodeURIComponent(id)}`, { method: "DELETE" }),
    tools: () => request<{ tools: AssistantTool[] }>("/assistant/tools").then((r) => r.tools),
    send: streamChat,
  },

  /* ---------- Voz ---------- */
  voice: {
    session: () => request<VoiceSession>("/voice/session", { method: "POST", body: "{}" }),
  },

  /* ---------- Organizador ---------- */
  planner: {
    list: <K extends PlannerKind>(kind: K, query = "") =>
      request<Record<K, PlannerItems[K][]>>(`/planner/${kind}${query}`).then((r) => r[kind]),
    create: <K extends PlannerKind>(kind: K, body: Record<string, unknown>) =>
      request<PlannerItems[K]>(`/planner/${kind}`, { method: "POST", body: JSON.stringify(body) }),
    update: <K extends PlannerKind>(kind: K, id: string, body: Record<string, unknown>) =>
      request<PlannerItems[K]>(`/planner/${kind}/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }),
    remove: (kind: PlannerKind, id: string) =>
      request<{ ok: boolean }>(`/planner/${kind}/${encodeURIComponent(id)}`, { method: "DELETE" }),
  },
  memory: {
    confirm: (id: string) =>
      request<PlannerMemory>(`/planner/memory/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status: "confirmed" }) }),
    blocks: () => request<{ blocks: MemoryBlock[] }>("/planner/memory-blocks").then((r) => r.blocks),
    setBlock: (id: MemoryBlockId, text: string) =>
      request<MemoryBlock>(`/planner/memory-blocks/${id}`, { method: "PUT", body: JSON.stringify({ text }) }),
    journal: () => request<{ journal: JournalEntry[] }>("/planner/journal").then((r) => r.journal),
    addJournal: (text: string) => request<JournalEntry>("/planner/journal", { method: "POST", body: JSON.stringify({ text }) }),
    removeJournal: (id: string) => request<{ ok: boolean }>(`/planner/journal/${encodeURIComponent(id)}`, { method: "DELETE" }),
    search: (q: string) => request<{ results: MemoryHit[] }>(`/planner/search?q=${encodeURIComponent(q)}`).then((r) => r.results),
  },
  notifications: {
    unseen: () => request<{ notifications: PlannerNotification[] }>("/notifications?unseen=1").then((r) => r.notifications),
    seen: (id?: string) => request<{ updated: number }>("/notifications/seen", { method: "POST", body: JSON.stringify(id ? { id } : {}) }),
  },
  telegram: {
    get: () => request<TelegramState>("/telegram"),
    approve: (code: string) => request<{ paired: TelegramPaired }>("/telegram/pairing", { method: "POST", body: JSON.stringify({ code }) }),
    reject: (code: string) => request<{ ok: boolean }>(`/telegram/pairing/${encodeURIComponent(code)}`, { method: "DELETE" }),
    revoke: (userId: string) => request<{ ok: boolean }>(`/telegram/paired/${encodeURIComponent(userId)}`, { method: "DELETE" }),
  },
  skills: {
    list: () => request<SkillsState>("/skills"),
    create: (markdown: string) => request<Skill>("/skills", { method: "POST", body: JSON.stringify({ markdown }) }),
    update: (name: string, markdown: string) => request<Skill>(`/skills/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify({ markdown }) }),
    setEnabled: (name: string, enabled: boolean) =>
      request<Skill>(`/skills/${encodeURIComponent(name)}`, { method: "PATCH", body: JSON.stringify({ enabled }) }),
    remove: (name: string) => request<{ ok: boolean }>(`/skills/${encodeURIComponent(name)}`, { method: "DELETE" }),
  },
  devices: {
    list: () => request<{ devices: VoiceDevice[] }>("/devices").then((r) => r.devices),
    create: (name: string) => request<{ device: VoiceDevice; token: string }>("/devices", { method: "POST", body: JSON.stringify({ name }) }),
    rename: (id: string, name: string) =>
      request<VoiceDevice>(`/devices/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ name }) }),
    remove: (id: string) => request<{ ok: boolean }>(`/devices/${encodeURIComponent(id)}`, { method: "DELETE" }),
  },
  connectors: {
    list: () => request<{ connectors: ConnectorStatus[] }>("/connectors").then((r) => r.connectors),
    create: (input: { id: string; name: string; url: string; token?: string }) =>
      request<ConnectorStatus>("/connectors", { method: "POST", body: JSON.stringify(input) }),
    update: (
      id: string,
      patch: { name?: string; url?: string; enabled?: boolean; readOnly?: boolean; tools?: Record<string, ConnectorDecision>; token?: string | null },
    ) => request<ConnectorStatus>(`/connectors/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) }),
    remove: (id: string) => request<{ deleted: string }>(`/connectors/${encodeURIComponent(id)}`, { method: "DELETE" }),
    test: (id: string) => request<ConnectorStatus>(`/connectors/${encodeURIComponent(id)}/test`, { method: "POST", body: "{}" }),
  },
  routines: {
    list: () => request<{ routines: Routine[]; errors: { file: string; error: string }[]; template: string; templates?: { morning: string; inbox: string } }>("/routines"),
    create: (yaml: string) => request<Routine>("/routines", { method: "POST", body: JSON.stringify({ yaml }) }),
    update: (id: string, yaml: string) => request<Routine>(`/routines/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ yaml }) }),
    setEnabled: (id: string, enabled: boolean) =>
      request<Routine>(`/routines/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ enabled }) }),
    remove: (id: string) => request<{ ok: boolean }>(`/routines/${encodeURIComponent(id)}`, { method: "DELETE" }),
    run: (id: string) => request<{ run: RoutineRun }>(`/routines/${encodeURIComponent(id)}/run`, { method: "POST", body: "{}" }).then((r) => r.run),
    runs: () => request<{ runs: RoutineRun[] }>("/routines/runs?limit=30").then((r) => r.runs),
  },
  proactivity: {
    get: () => request<ProactivitySettings>("/proactivity"),
    set: (settings: ProactivitySettings) => request<ProactivitySettings>("/proactivity", { method: "PUT", body: JSON.stringify(settings) }),
  },
  policy: {
    get: () => request<{ decisions: Record<string, ToolDecision> }>("/assistant/policy").then((r) => r.decisions),
    set: (decisions: Record<string, ToolDecision>) =>
      request<{ decisions: Record<string, ToolDecision> }>("/assistant/policy", { method: "PUT", body: JSON.stringify({ decisions }) }).then(
        (r) => r.decisions,
      ),
  },

  /* ---------- Profile ---------- */
  profile: {
    get: () => request<ProfileResponse>("/profile"),
    save: (patch: Partial<Record<ProfileFieldName, string>>) =>
      request<ProfileResponse>("/profile", { method: "PUT", body: JSON.stringify(patch) }),
    saveDesired: (patch: Partial<Omit<DesiredProfile, "updatedAt">>) =>
      request<ProfileResponse>("/profile/desired", { method: "PUT", body: JSON.stringify(patch) }),
    importCv: (mediaId: string) =>
      request<CvImportResult>(`/profile/cv/${mediaId}`, { method: "POST", body: "{}" }),
  },
};

/* ---------- Perfil formal (Fase 2) ---------- */

export type FindingSource = "github" | "devto" | "website" | "wikipedia" | "manual";
export type InsightKind = "summary" | "headline" | "experience" | "education" | "skill" | "achievement" | "topic" | "interest" | "tone";

export type PersonaSources = {
  consent: boolean;
  consentAt: string | null;
  github: string;
  devto: string;
  wikipedia: string;
  urls: string[];
  updatedAt: string;
};

export type Finding = { id: string; source: FindingSource; url: string; title: string; text: string; fetchedAt: string };

export type Insight = {
  id: string;
  kind: InsightKind;
  text: string;
  sources: string[];
  origin: "llm" | "manual";
  createdAt: string;
  updatedAt: string;
};

export type EditorialPlan = { topics: string[]; postsPerWeek: number; tone: string; audience: string; language: string; updatedAt: string };

export type Persona = {
  sources: PersonaSources;
  findings: Finding[];
  insights: Insight[];
  plan: EditorialPlan;
  cv: { filename: string; importedAt: string; chars: number } | null;
  synthesis: { at: string; model: string } | null;
  updatedAt: string;
};

type PersonaResponse = { persona: Persona };
const personaReq = <T = PersonaResponse>(path: string, method = "GET", body?: unknown) =>
  request<T>(`/persona${path}`, method === "GET" ? {} : { method, body: JSON.stringify(body ?? {}) });

export const personaApi = {
  get: () => personaReq(""),
  saveSources: (patch: Partial<Pick<PersonaSources, "consent" | "github" | "devto" | "wikipedia" | "urls">>) =>
    personaReq("/sources", "PUT", patch),
  research: () =>
    personaReq<PersonaResponse & { found: number; errors: { source: FindingSource; target: string; message: string }[] }>("/research", "POST"),
  addNote: (note: { title: string; text: string; url?: string }) => personaReq("/findings", "POST", note),
  removeFinding: (id: string) => personaReq(`/findings/${encodeURIComponent(id)}`, "DELETE"),
  forgetCv: () => personaReq("/cv", "DELETE"),
  synthesize: () => personaReq<PersonaResponse & { added: number; discarded: number }>("/synthesize", "POST"),
  addInsight: (kind: InsightKind, text: string) => personaReq("/insights", "POST", { kind, text }),
  updateInsight: (id: string, text: string) => personaReq(`/insights/${encodeURIComponent(id)}`, "PUT", { text }),
  removeInsight: (id: string) => personaReq(`/insights/${encodeURIComponent(id)}`, "DELETE"),
  savePlan: (patch: Partial<Omit<EditorialPlan, "updatedAt">>) => personaReq("/plan", "PUT", patch),
  generateDrafts: (count: number, topic?: string) =>
    personaReq<{ created: Action[]; errors: string[] }>("/drafts", "POST", { count, ...(topic ? { topic } : {}) }),
};

/** Plantilla de WhatsApp: nombre, idioma y los valores de {{1}}, {{2}}… */
export type WhatsAppTemplate = { name: string; language: string; params: string[] };

/* ---------- Configuración y credenciales ---------- */

export type MaskedField = { set: boolean; value?: string; masked?: string };

export type CredentialField = {
  key: string;
  label: string;
  secret: boolean;
  placeholder?: string;
  help?: string;
  /** `date`: fecha AAAA-MM-DD; el servidor la valida al guardar. */
  type?: "date";
};

/** Cuándo vence la conexión con una red, para avisar antes de que falle una publicación. */
export type TokenStatus = {
  network: string;
  label: string;
  expiresAt: string;
  daysLeft: number;
  state: "ok" | "expiring" | "expired";
  renew: string;
};

export type NetworkDefinition = {
  id: string;
  label: string;
  supported: boolean;
  api: string;
  fields: CredentialField[];
};

export type LlmProvider = {
  id: string;
  label: string;
  defaultBaseUrl: string;
  keyRequired: boolean;
};

export type Settings = {
  credentials: {
    llm: Record<string, MaskedField>;
    networks: Record<string, Record<string, MaskedField>>;
    updatedAt?: string;
  };
  networks: NetworkDefinition[];
  llmProviders: LlmProvider[];
  linkedinRedirectUri: string;
  /** Solo las redes conectadas con una fecha de vencimiento conocida. */
  tokens: TokenStatus[];
  encryption: "env-key" | "file-key";
};

export type Patch = Record<string, string | null>;

export const settingsApi = {
  get: () => request<Settings>("/settings"),
  saveLlm: (patch: Patch) => request<Settings>("/settings/llm", { method: "PUT", body: JSON.stringify(patch) }),
  saveNetwork: (id: string, patch: Patch) =>
    request<Settings>(`/settings/networks/${id}`, { method: "PUT", body: JSON.stringify(patch) }),
  testLlm: () =>
    request<{ ok: boolean; models: string[]; modelFound: boolean | null }>("/settings/llm/test", {
      method: "POST",
      body: "{}",
    }),
  testNetwork: (id: string) =>
    request<{ ok: boolean; name: string | null; authorUrn: string }>(`/settings/networks/${id}/test`, {
      method: "POST",
      body: "{}",
    }),
  startLinkedin: () => request<{ url: string }>("/oauth/linkedin/start", { method: "POST", body: "{}" }),
};

/** Nombre de quien revisa, guardado en este navegador desde Ajustes → General. */
const NAME_KEY = "social-pilot.reviewer";
export function getName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}
export function setName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    /* almacenamiento no disponible */
  }
}

/* ---------- Asistente (chat) ---------- */

export type ChatToolView = {
  id: string;
  name: string;
  status: "ok" | "error" | "confirmation" | "running";
  /** Acción pendiente en la cola de aprobación que creó la herramienta. */
  actionId?: string;
  /** Mensaje de WhatsApp listo para que la persona lo envíe. */
  draftId?: string;
};
export type ChatMessageView = { role: "user" | "assistant"; content: string; /** Llevaba una foto, que no se guardó. */ photo?: true; tools?: ChatToolView[] };
export type PendingConfirmation = { tool: string; args: Record<string, unknown>; requestedAt: string };

export type ConversationSummary = {
  id: string;
  channel: "chat" | "voice" | "telegram" | "routine";
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
};

export type ConversationView = {
  id: string;
  channel: "chat" | "voice" | "telegram" | "routine";
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessageView[];
  pendingConfirmation: PendingConfirmation | null;
};

export type ToolDecision = "allow" | "confirm" | "deny";
export type AssistantTool = { name: string; description: string; decision: ToolDecision; defaultDecision?: ToolDecision };

/* ---------- Organizador ---------- */

export type PlannerTask = {
  id: string;
  title: string;
  notes?: string;
  due?: string;
  priority: "low" | "normal" | "high";
  status: "open" | "done";
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
};
export type PlannerNote = { id: string; title: string; body?: string; tags: string[]; createdAt: string; updatedAt: string };
export type PlannerReminder = {
  id: string;
  text: string;
  at: string;
  repeat: "none" | "daily" | "weekdays" | "weekly";
  status: "scheduled" | "done" | "cancelled";
  createdAt: string;
  lastFiredAt?: string;
};
export type PlannerEvent = {
  id: string;
  title: string;
  start: string;
  end?: string;
  allDay: boolean;
  location?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
};
export type PlannerMemory = {
  id: string;
  text: string;
  source: "user" | "assistant";
  /** `inferred`: el asistente lo dedujo y todavía no lo confirmaste. */
  status: "confirmed" | "inferred";
  createdAt: string;
  updatedAt: string;
};
export type MemoryBlockId = "persona" | "preferencias" | "contexto";
export type MemoryBlock = { id: MemoryBlockId; text: string; updatedBy: "user" | "assistant"; updatedAt: string };
export type JournalEntry = { id: string; day: string; text: string; source: "user" | "assistant"; createdAt: string };
export type MemoryHit = {
  kind: "fact" | "journal" | "note" | "conversation";
  ref: string;
  excerpt: string;
  at: string;
  channel?: string;
  title?: string;
  score: number;
};
export type PlannerNotification = {
  id: string;
  kind: "reminder" | "system" | "routine";
  title: string;
  refId: string;
  createdAt: string;
  notBefore?: string;
  seenAt?: string;
};

export type PlannerItems = {
  tasks: PlannerTask;
  notes: PlannerNote;
  reminders: PlannerReminder;
  events: PlannerEvent;
  memory: PlannerMemory;
};
export type PlannerKind = keyof PlannerItems;

export type TelegramAccount = { userId: string; chatId: string; name: string; username?: string };
export type TelegramPairingRequest = TelegramAccount & { code: string; display: string; createdAt: string; expiresAt: string };
export type TelegramPaired = TelegramAccount & { pairedAt: string; pairedBy: string };
export type TelegramState = {
  enabled: boolean;
  approvals: boolean;
  chat: boolean;
  error?: string;
  requests: TelegramPairingRequest[];
  paired: TelegramPaired[];
};

export type Skill = {
  name: string;
  description: string;
  markdown: string;
  source: "builtin" | "custom";
  enabled: boolean;
  overridesBuiltin: boolean;
};
export type SkillsState = { skills: Skill[]; errors: { file: string; error: string }[]; template: string };

export type VoiceDevice = { id: string; name: string; tokenHint: string; createdAt: string; lastSeenAt?: string; firmware?: string };

export type ChatRequest = {
  message?: string;
  conversationId?: string;
  confirmation?: "approve" | "reject";
  /** JPEG en base64. Se usa en ese turno y no se guarda. */
  photo?: string;
};

export type ChatEvent =
  | { type: "conversation"; id: string }
  | { type: "text"; delta: string }
  | { type: "tool_call"; id: string; tool: string; args: Record<string, unknown> }
  | { type: "tool_result"; id: string; tool: string; result: string }
  | { type: "tool_error"; id: string; tool: string; message: string }
  | { type: "confirmation_required"; id: string; tool: string; args: Record<string, unknown> }
  | { type: "confirmation_resolved"; tool: string; decision: "approve" | "reject" }
  | { type: "done"; text: string; conversation: ConversationSummary }
  | { type: "error"; message: string };

const CHAT_EVENTS = new Set<ChatEvent["type"]>([
  "conversation",
  "text",
  "tool_call",
  "tool_result",
  "tool_error",
  "confirmation_required",
  "confirmation_resolved",
  "done",
  "error",
]);

/** Convierte un evento SSE de /api/chat en un ChatEvent; descarta lo que no reconoce. */
export function toChatEvent(event: SseEvent): ChatEvent | null {
  if (!CHAT_EVENTS.has(event.event as ChatEvent["type"])) return null;
  try {
    const data = JSON.parse(event.data) as Record<string, unknown>;
    return { ...data, type: event.event } as ChatEvent;
  } catch {
    return null;
  }
}

/**
 * Manda un mensaje al asistente y entrega los eventos mientras llegan. Cancelar
 * la señal corta el turno en el servidor (y no se guarda).
 */
async function streamChat(body: ChatRequest, onEvent: (event: ChatEvent) => void, signal?: AbortSignal): Promise<void> {
  const headers = requestHeaders({ body: "{}" });
  headers.Accept = "text/event-stream";
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch("/api/chat", { method: "POST", headers, body: JSON.stringify(body), signal: signal ?? null });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError(0, humanError((e as Error).message));
  }
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, humanError(data.error ?? `Error ${res.status}`, res.status));
  }
  await readSseStream(res.body, (raw) => {
    const event = toChatEvent(raw);
    if (event) onEvent(event);
  });
}

/* ---------- Voz (WebSocket, protocolo v1) ---------- */

export type VoiceSession = { ticket: string | null; expiresAt: string; path: string };

export type VoiceState = "idle" | "listening" | "thinking" | "speaking";

export type VoiceMetrics = { sttMs: number; firstTextMs: number; firstAudioMs: number | null; totalMs: number; sttChunks: number };

/** Mensajes JSON que manda el servidor de voz (el audio llega en binario). */
export type VoiceServerMessage =
  | { type: "auth_ok"; sessionId: string; protocol?: number; features?: string[] }
  | { type: "auth_error"; reason: string }
  | { type: "ready" }
  | { type: "state"; state: VoiceState }
  | { type: "transcription"; text: string; confidence: number; continued?: boolean }
  | { type: "conversation"; id: string }
  | { type: "response_delta"; text: string }
  | { type: "response_text"; text: string }
  | { type: "tool"; id: string; name: string; status: "running" | "ok" | "error" }
  | { type: "confirmation_required"; tool: string; args: Record<string, unknown> }
  | { type: "audio_start"; sampleRate: number; format: "pcm16" }
  | { type: "audio_end" }
  | { type: "audio_stop" }
  | ({ type: "metrics" } & VoiceMetrics)
  | { type: "device_command"; id: string; name: string; args: Record<string, unknown> }
  | { type: "pong" }
  | { type: "error"; code: string; message: string };
