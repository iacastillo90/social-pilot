import {
  Assistant,
  ConnectorHub,
  RoutineEngine,
  withConnectors,
  withRoutineTools,
  type ConnectRemote,
  type ConversationRepository,
  type ToolProvider,
} from "@social-pilot/assistant";
import {
  EMAIL_CONNECTOR,
  PublishError,
  type ConnectorCallPayload,
  ActionService,
  createLogger,
  type ApprovalsStore,
  type AuditLog,
  type ConnectorStore,
  type CredentialsStore,
  type DeviceRegistry,
  type DraftLog,
  type Logger,
  type NetworkPublisher,
  type PersonaStore,
  type Planner,
  type PostPublisher,
  type ProactivityStore,
  type ProfileStore,
  type QuotaStore,
  type RoutineRunLog,
  type RoutineStore,
  type SkillStore,
  type SocialNetwork,
  type EmailReplyInput,
  type InboxStore,
  assertImageSize,
  type PostNetwork,
} from "@social-pilot/core";
import type { ExternalCalendarSource } from "@social-pilot/adapters";
import { createInProcessToolProvider } from "@social-pilot/mcp-server";

import type { CvExtractors } from "../cv.js";
import { createApprovalExecutor } from "../executor.js";
import { HttpError } from "../http.js";
import { createLlmClient, type LlmClient } from "../llm.js";
import type { MediaStore } from "../media.js";
import { createPersonaService } from "../persona.js";
import { createResearcher, type ResearchDeps } from "../research.js";
import { createSettings } from "../settings.js";
import type { TelegramAccessStore, TelegramStatus } from "../telegram-access.js";
import type { VoiceSessionIssuer } from "../voice.js";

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
  /** Publicadores de Facebook, Instagram, TikTok, Telegram, Bluesky y WhatsApp (credenciales guardadas o variables de entorno). */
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
  /**
   * Servidores MCP externos (Ajustes > Conectores). Necesita `credentials` para
   * los tokens. Sin esto, /api/connectors responde 501 y el asistente no los ve.
   */
  connectors?: ConnectorStore | undefined;
  /** Hub ya armado (el que comparte con el programador de main); si falta, se arma uno. */
  connectorHub?: ConnectorHub | undefined;
  /**
   * Manda una respuesta de correo aprobada (conector propio "email", ver
   * `queueEmailReply`). Sin él, aprobarla falla con un error visible.
   */
  emailReply?: ((payload: ConnectorCallPayload) => Promise<{ text: string }>) | undefined;
  /** Bandeja de entrada: el chat la lee con inbox_list e inbox_read (y responde con inbox_draft_reply si hay correo). */
  inbox?: InboxStore | undefined;
  /** Calendarios propios por CalDAV, solo lectura (calendar_external_list). */
  externalCalendar?: ExternalCalendarSource | undefined;
  /** Solo para tests: cómo abrir la sesión con un conector. */
  connectorConnect?: ConnectRemote | undefined;
  /**
   * Rutinas, su historial y las horas de silencio. Con `planner` y el chat
   * configurado arman el motor de rutinas; sin esto, /api/routines responde 501.
   */
  routines?: { store: RoutineStore; runs: RoutineRunLog; proactivity: ProactivityStore } | undefined;
  /**
   * Telegram: quién puede conversar con el bot y cómo está configurado. Sin
   * esto, /api/telegram responde 501.
   */
  telegram?: { access: TelegramAccessStore; status: TelegramStatus } | undefined;
  /** Habilidades del asistente. Sin esto, el asistente no las ve y /api/skills responde 501. */
  skills?: SkillStore | undefined;
  /** Solo para tests: el reloj del motor de rutinas. */
  now?: (() => Date) | undefined;
};

/** MIME aceptados por la Images API de LinkedIn (no acepta webp). */
export const PUBLISHABLE_IMAGE_TYPES = ["image/jpeg", "image/png"];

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

/** Nombre con que la API marca lo que ejecuta (también su programador). */
export const EXECUTOR_OWNER = "api";

/**
 * Una acción aprobada de conector va al correo propio o al hub de conectores MCP. Un
 * servidor MCP externo no puede hacerse pasar por el correo: el id "email" es reservado.
 */
export function routeConnectorCall(
  payload: ConnectorCallPayload,
  email: ((payload: ConnectorCallPayload) => Promise<{ text: string }>) | undefined,
  hub: ((payload: ConnectorCallPayload) => Promise<{ text: string }>) | undefined,
): Promise<{ text: string }> {
  if (payload.connector === EMAIL_CONNECTOR) {
    if (!email) return Promise.reject(new PublishError("El correo no está configurado (ver docs/CREDENCIALES.md)."));
    return email(payload);
  }
  if (!hub) return Promise.reject(new PublishError("Los conectores no están disponibles en este proceso."));
  return hub(payload);
}

/** Lo que comparten las áreas de la API: dependencias y servicios armados una sola vez. */
export type ApiContext = ReturnType<typeof createApiContext>;

export function createApiContext(deps: ApiDependencies) {
  const logger = deps.logger ?? createLogger({ service: "api" });
  const wrapPublisher = (publisher: PostPublisher | undefined): PostPublisher | undefined =>
    publisher && deps.mediaStore ? withMediaImages(publisher, deps.mediaStore) : publisher;

  // El hub y el servicio se necesitan entre sí: el hub encola y el servicio ejecuta lo aprobado.
  let connectorHub: ConnectorHub | undefined = deps.connectorHub;
  const hasHub = Boolean(deps.connectorHub || (deps.connectors && deps.credentials));
  const service = new ActionService({
    owner: EXECUTOR_OWNER,
    ...(hasHub || deps.emailReply
      ? {
          executeConnectorCall: (payload: ConnectorCallPayload) =>
            routeConnectorCall(payload, deps.emailReply, hasHub ? (p) => requireConnectors().hub.execute(p) : undefined),
        }
      : {}),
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

  const executor = createApprovalExecutor({ service, approvalsStore: deps.approvalsStore, logger: logger.child({ component: "executor" }) });

  if (!connectorHub && deps.connectors && deps.credentials) {
    connectorHub = new ConnectorHub({
      store: deps.connectors,
      credentials: deps.credentials,
      queue: (input) => service.queueConnectorCall(input),
      ...(deps.connectorConnect ? { connect: deps.connectorConnect } : {}),
    });
  }

  function requireConnectors(): { hub: ConnectorHub; store: ConnectorStore; credentials: CredentialsStore } {
    if (!connectorHub || !deps.connectors || !deps.credentials) throw new HttpError(501, "Connectors not configured");
    return { hub: connectorHub, store: deps.connectors, credentials: deps.credentials };
  }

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
    deps.llm ?? (deps.credentials ? createLlmClient({ credentials: deps.credentials, onTiming: (timing) => logger.info("llm timing", timing), ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}) }) : undefined);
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

  const withHub = (tools: ToolProvider): ToolProvider => (connectorHub ? withConnectors(tools, connectorHub) : tools);

  // El motor de rutinas usa al asistente y el asistente lanza tareas con el motor:
  // las herramientas lo toman cuando ya existe.
  let routineEngine: RoutineEngine | undefined;
  const withRoutines = (tools: ToolProvider): ToolProvider =>
    deps.routines && deps.planner
      ? withRoutineTools(tools, lazyEngine(() => routineEngine), deps.routines.store, deps.routines.runs)
      : tools;

  const assistant =
    llm && deps.conversations
      ? new Assistant({
          llm,
          repository: deps.conversations,
          tools: withRoutines(withHub(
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
              ...(deps.inbox ? { inbox: deps.inbox } : {}),
              ...(deps.externalCalendar ? { externalCalendar: deps.externalCalendar } : {}),
              ...(deps.inbox && deps.emailReply ? { queueEmailReply: (input: EmailReplyInput) => service.queueEmailReply(input) } : {}),
            }) as ToolProvider),
          )),
          ...(deps.planner ? { planner: deps.planner } : {}),
          ...(deps.skills ? { skills: deps.skills } : {}),
          ...(deps.timeZone ? { timeZone: deps.timeZone } : {}),
          ...(deps.now ? { now: deps.now } : {}),
        })
      : undefined;

  const assistantConfigured = async () =>
    Boolean((await deps.credentials?.readMasked().catch(() => undefined))?.llm.provider?.set);

  if (assistant && deps.planner && deps.routines) {
    routineEngine = new RoutineEngine({
      assistant,
      routines: deps.routines.store,
      runs: deps.routines.runs,
      proactivity: deps.routines.proactivity,
      planner: deps.planner,
      timeZone: deps.timeZone ?? "UTC",
      // Con un LLM inyectado (pruebas) no hace falta mirar Ajustes.
      ...(deps.llm ? {} : { ready: assistantConfigured }),
      logger: logger.child({ component: "routines" }),
      ...(deps.now ? { now: deps.now } : {}),
    });
  }

  function requireRoutines(): { engine: RoutineEngine; store: RoutineStore; runs: RoutineRunLog; proactivity: ProactivityStore } {
    if (!routineEngine || !deps.routines) throw new HttpError(501, "Routines not configured");
    return { engine: routineEngine, ...deps.routines };
  }

  function requireTelegram(): { access: TelegramAccessStore; status: TelegramStatus } {
    if (!deps.telegram) throw new HttpError(501, "Telegram not configured");
    return deps.telegram;
  }

  function requireSkills(): SkillStore {
    if (!deps.skills) throw new HttpError(501, "Skills not configured");
    return deps.skills;
  }

  function requireChat(): { assistant: Assistant; conversations: ConversationRepository } {
    if (!assistant || !deps.conversations) throw new HttpError(501, "Chat not configured");
    return { assistant, conversations: deps.conversations };
  }

  /** Una publicación solo puede referenciar un `post_image` ya subido y de tipo publicable. */
  async function assertPostImage(imageMediaId: string | null | undefined, network: PostNetwork = "linkedin"): Promise<void> {
    if (typeof imageMediaId !== "string") return;
    if (!deps.mediaStore) throw new HttpError(501, "Media store not configured");
    const asset = await deps.mediaStore.get(imageMediaId);
    if (!asset) throw new HttpError(400, `Unknown imageMediaId: ${imageMediaId}`);
    if (asset.kind !== "post_image") throw new HttpError(400, "imageMediaId must reference a post_image asset");
    if (!PUBLISHABLE_IMAGE_TYPES.includes(asset.contentType)) {
      throw new HttpError(415, "LinkedIn only publishes JPEG or PNG images");
    }
    assertImageSize(network, asset.size);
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
    const [facebook, instagram, tiktok, telegram, bluesky, whatsapp] = await Promise.all([
      check("facebook"),
      check("instagram"),
      check("tiktok"),
      check("telegram"),
      check("bluesky"),
      check("whatsapp"),
    ]);
    return { facebook, instagram, tiktok, telegram, bluesky, whatsapp };
  }

  const publishingEnabled = async () => Boolean(await service.getPublisher().catch(() => undefined));

  return {
    deps,
    logger,
    service,
    executor,
    settings,
    researcher,
    personaService,
    requireChat,
    requireConnectors,
    requireRoutines,
    requireTelegram,
    requireSkills,
    routineEngine,
    /** El asistente y sus conversaciones, si hay chat: los usa el bot de Telegram. */
    chat: assistant && deps.conversations ? { assistant, conversations: deps.conversations } : undefined,
    assertPostImage,
    assertPostVideo,
    connectedNetworks,
    publishingEnabled,
    assistantConfigured,
  };
}

/** El motor de rutinas visto desde las herramientas, que se arman antes que él. */
function lazyEngine(get: () => RoutineEngine | undefined): Pick<RoutineEngine, "startBackground" | "view"> {
  const engine = (): RoutineEngine => {
    const current = get();
    if (!current) throw new Error("Las rutinas no están disponibles en este proceso.");
    return current;
  };
  return { startBackground: (input) => engine().startBackground(input), view: () => engine().view() };
}
