#!/usr/bin/env node
import {
  createEmailReplyExecutor,
  createImapSource,
  createNetworkPublisherResolver,
  createPublisherResolver,
  calDavConfigFromEnv,
  createCalDavSource,
  createSmtpSender,
  emailAccountFromEnv,
} from "@social-pilot/adapters";
import {
  ActionService,
  checkSecretKey,
  createApprovalsStore,
  createAuditLog,
  createConnectorStore,
  createCredentialsStore,
  createDraftLog,
  createPersonaStore,
  createProfileStore,
  createDeviceRegistry,
  createPlanner,
  createProactivityStore,
  createRoutineRunLog,
  createRoutineStore,
  createSkillStore,
  createLogger,
  createQuotaStore,
  InboxStore,
  loadConfig,
  resolveAccessToken,
  VOICE_TOKEN_FILE,
  parseLogLevel,
  startPeriodic,
} from "@social-pilot/core";

import { ConnectorHub, ConversationRepository } from "@social-pilot/assistant";

import { createDeliveryCheck } from "./delivery-check.js";
import { createTokenExpiryCheck } from "./token-expiry.js";
import { describeDashboardAuth, resolveDashboardAuth } from "./auth.js";
import {
  remoteVoiceTranscriber,
  routeConnectorCall,
  createApiServer,
  createMediaAccess,
  createMediaStore,
  EXECUTOR_OWNER,
  createTelegramAccessStore,
  createTelegramBot,
  loadPublicMediaSecret,
  telegramConfigFromEnv,
  withMediaImages,
} from "./index.js";
import { createVoiceSessionIssuer } from "./voice.js";

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "127.0.0.1";
const logger = createLogger({ service: "api", level: parseLogLevel(process.env.LOG_LEVEL) });
const secretKeyWarning = checkSecretKey(process.env.SOCIAL_PILOT_SECRET_KEY);
if (secretKeyWarning) logger.warn(secretKeyWarning);
const credentials = createCredentialsStore();
const publicUrl = process.env.PUBLIC_URL?.trim() || "http://localhost:5173";
const dashboardAuth = await resolveDashboardAuth(process.env, loadConfig().storageDir);
const authToken = dashboardAuth.mode === "token" ? dashboardAuth.token : undefined;

const mediaStore = createMediaStore();
const profileStore = createProfileStore();
const personaStore = createPersonaStore();
// `createApiHandler` envuelve el publisher para resolver las imágenes del almacén.
const resolvePublisher = createPublisherResolver(credentials);
// Facebook, Instagram, TikTok, Telegram, Bluesky y WhatsApp. Instagram descarga la imagen desde un
// enlace firmado y temporal, así que solo funciona si PUBLIC_URL es https.
const publicMediaSecret = await loadPublicMediaSecret(loadConfig().storageDir);
const resolveNetworkPublisher = createNetworkPublisherResolver({
  credentials,
  env: process.env,
  media: createMediaAccess({ mediaStore, publicUrl: process.env.PUBLIC_URL?.trim(), secret: publicMediaSecret }),
});

const stores = {
  approvalsStore: createApprovalsStore(),
  auditLog: createAuditLog(),
  quotaStore: createQuotaStore(),
  draftLog: createDraftLog(),
};

const config = loadConfig();
const planner = createPlanner({ storageDir: config.storageDir, timeZone: config.timezone });
// Conectores MCP externos: un solo hub para el chat, la cola y el programador.
const connectors = createConnectorStore({ storageDir: config.storageDir });
const connectorHub: ConnectorHub = new ConnectorHub({ store: connectors, credentials, queue: (input) => scheduler.queueConnectorCall(input) });
// Correo (opcional): la bandeja lo lee cada EMAIL_POLL_MS y las respuestas aprobadas salen por SMTP.
const emailAccount = emailAccountFromEnv(process.env);
const INBOX_RETENTION_DAYS = Number(process.env.INBOX_RETENTION_DAYS ?? 30) || 30;
// La primera lectura trae solo lo de los días que se guardan, no la casilla entera.
const emailConfig = emailAccount && "config" in emailAccount ? { ...emailAccount.config, firstSyncDays: INBOX_RETENTION_DAYS } : undefined;
const emailReply = emailConfig ? createEmailReplyExecutor(createSmtpSender(emailConfig)) : undefined;
if (emailAccount && "error" in emailAccount) logger.error("email disabled", { error: emailAccount.error });
// IMAP no se consulta en cada vuelta del programador (30 s): cada EMAIL_POLL_MS, por defecto 5 minutos.
const EMAIL_POLL_MS = Math.max(60_000, Number(process.env.EMAIL_POLL_MS ?? 300_000) || 300_000);
let lastEmailPoll = 0;
// Calendarios propios por CalDAV (opcional, solo lectura).
const calDav = calDavConfigFromEnv(process.env);
if (calDav && "error" in calDav) logger.error("calendar disabled", { error: calDav.error });
const externalCalendar = calDav && "config" in calDav ? createCalDavSource(calDav.config) : undefined;
const inbox = new InboxStore(config.storageDir, { retentionDays: INBOX_RETENTION_DAYS });
// Telegram: con el token solo, conversa con cuentas emparejadas; con las dos listas, también aprueba.
const telegramConfig = telegramConfigFromEnv(process.env);
const telegramAccess = createTelegramAccessStore({ storageDir: config.storageDir });
const telegramReady = Boolean(telegramConfig && !("error" in telegramConfig));
const telegramStatus = {
  enabled: telegramReady,
  approvals: Boolean(telegramConfig && !("error" in telegramConfig) && telegramConfig.allowedChatIds.length),
  chat: telegramReady,
  ...(telegramConfig && "error" in telegramConfig ? { error: telegramConfig.error } : {}),
};

const server = createApiServer({
  ...stores,
  connectors,
  connectorHub,
  ...(emailReply ? { emailReply } : {}),
  inbox,
  ...(externalCalendar ? { externalCalendar } : {}),
  mediaStore,
  profileStore,
  personaStore,
  resolvePublisher,
  resolveNetworkPublisher,
  publicMediaSecret,
  credentials,
  publicUrl,
  authToken,
  conversations: new ConversationRepository({ storageDir: config.storageDir }),
  timeZone: config.timezone,
  planner,
  devices: createDeviceRegistry({ storageDir: config.storageDir }),
  voiceSessions: createVoiceSessionIssuer(process.env, config.storageDir),
  routines: {
    store: createRoutineStore({ storageDir: config.storageDir }),
    runs: createRoutineRunLog({ storageDir: config.storageDir }),
    proactivity: createProactivityStore({ storageDir: config.storageDir }),
  },
  telegram: { access: telegramAccess, status: telegramStatus },
  skills: createSkillStore({ storageDir: config.storageDir }),
  logger,
  storageDir: config.storageDir,
});

// Lo que este proceso dejó a medias al caerse queda como incierto antes de aceptar
// pedidos: así no se confunde con algo que empiece ahora.
await server.actions
  .recoverOwn()
  .then((actions) => actions.forEach((a) => logger.warn("publication interrupted, marked as failed", { actionId: a.id })))
  .catch((error: unknown) => logger.error("recovery failed", { error }));

server.listen(port, host, () => {
  void logStartup();
});
server.executor.start();

async function logStartup(): Promise<void> {
  const publisher = await resolvePublisher().catch(() => undefined);
  logger.info("listening", {
    url: `http://${host}:${port}`,
    storage: config.storageDir,
    media: mediaStore.mode,
    publishing: publisher ? "enabled" : "disabled (no LinkedIn token)",
    auth: describeDashboardAuth(dashboardAuth),
  });
}

// Publica lo que el humano aprobó con hora programada y dispara recordatorios.
// Mismo publisher que la API: resuelve las imágenes del almacén de materiales.
const scheduler: ActionService = new ActionService({
  owner: EXECUTOR_OWNER,
  ...stores,
  resolvePublisher: async () => {
    const publisher = await resolvePublisher();
    return publisher ? withMediaImages(publisher, mediaStore) : undefined;
  },
  resolveNetworkPublisher,
  executeConnectorCall: (payload) => routeConnectorCall(payload, emailReply, (p) => connectorHub.execute(p)),
});

const recoverInterrupted = async () => {
  const recovered = await scheduler.recoverInterrupted();
  for (const action of recovered) logger.warn("publication interrupted, marked as failed", { actionId: action.id });
};

const checkDeliveries = createDeliveryCheck({ service: scheduler, notify: planner.notifications.notify, logger });
const checkTokenExpiry = createTokenExpiryCheck({ credentials, notify: planner.notifications.notify });

const SCHEDULER_MS = Number(process.env.SOCIAL_PILOT_SCHEDULER_MS ?? 30000);
const periodic = startPeriodic(
  [
    {
      name: "scheduled-posts",
      run: async () => {
        const r = await scheduler.executeDue();
        if (r.executed.length) logger.info("scheduled posts published", { count: r.executed.length, ids: r.executed });
        for (const f of r.failed) logger.error("scheduled post failed", { actionId: f.id, error: f.error });
      },
    },
    // Respaldo: normalmente el ejecutor ya vio el cambio en la cola.
    { name: "approved-now", run: () => server.executor.run() },
    {
      // Recordatorios vencidos: dejan un aviso para el dashboard y la voz.
      name: "reminders",
      run: async () => {
        const fired = await planner.reminders.fireDue();
        if (fired.length) logger.info("reminders fired", { count: fired.length });
      },
    },
    { name: "interrupted-posts", run: recoverInterrupted },
    // Videos que TikTok recibió y seguía procesando: puede rechazarlos después.
    { name: "deliveries", run: checkDeliveries },
    ...(emailConfig
      ? [
          {
            // Correo nuevo a la bandeja; todo lo que trae es contenido externo, nunca una orden.
            name: "inbox-email",
            run: async () => {
              if (Date.now() - lastEmailPoll < EMAIL_POLL_MS) return;
              lastEmailPoll = Date.now();
              const source = createImapSource(emailConfig);
              const batch = await source.fetchNew(await inbox.cursor("email"));
              const result = await inbox.ingest(batch.messages);
              await inbox.setCursor("email", batch.cursor);
              await inbox.purge();
              if (result.added.length) logger.info("inbox: new email", { count: result.added.length });
              if (result.rejected.length) logger.warn("inbox: email rejected", { count: result.rejected.length });
            },
          },
        ]
      : []),
    {
      // Rutinas cuyo minuto llegó, tareas en segundo plano y la revisión periódica.
      name: "routines",
      run: async () => {
        const result = await server.routines?.tick();
        if (result?.started.length) logger.info("routines started", { ids: result.started.map((r) => r.routineId) });
        if (result?.reviewed) logger.info("proactive review", { notices: result.reviewed });
      },
    },
    {
      // Tokens de redes que vencen pronto: un aviso antes de que falle una publicación.
      name: "token-expiry",
      run: async () => {
        const warned = await checkTokenExpiry();
        if (warned.length) logger.warn("network tokens expiring", { networks: warned.map((s) => s.network) });
      },
    },
  ],
  SCHEDULER_MS,
  logger,
);
// Una publicación que quedó a medias por un reinicio se marca fallida al arrancar; una rutina, igual.
recoverInterrupted().catch((error: unknown) => logger.error("recovery failed", { error }));
server.routines
  ?.recover()
  .then((runs) => runs.forEach((run) => logger.warn("routine run interrupted, marked as failed", { runId: run.id })))
  .catch((error: unknown) => logger.error("routine recovery failed", { error }));

let stopTelegram: (() => void) | undefined;
// Notas de voz de Telegram: las transcribe el servidor de voz (VOICE_TRANSCRIBE_URL, p. ej. http://voice:8790/transcribe).
const transcribeUrl = process.env.VOICE_TRANSCRIBE_URL?.trim();
let voiceSecret: Promise<string> | undefined;
const telegramVoice = transcribeUrl
  ? remoteVoiceTranscriber({
      url: transcribeUrl,
      secret: () =>
        (voiceSecret ??= resolveAccessToken({ envValue: process.env.VOICE_AUTH_TOKEN, storageDir: config.storageDir, fileName: VOICE_TOKEN_FILE }).then(
          (resolved) => resolved.token,
        )),
    })
  : undefined;
if (telegramConfig && "error" in telegramConfig) {
  logger.error("Telegram desactivado", { reason: telegramConfig.error });
} else if (telegramConfig) {
  stopTelegram = createTelegramBot({
    config: telegramConfig,
    approvalsStore: stores.approvalsStore,
    service: scheduler,
    executor: server.executor,
    storageDir: config.storageDir,
    timeZone: config.timezone,
    chat: server.chat ? { ...server.chat, access: telegramAccess, ...(telegramVoice ? { voice: telegramVoice } : {}) } : undefined,
    log: (message) => logger.warn("telegram", { message }),
  }).start();
  logger.info("Telegram enabled", { approvalChats: telegramConfig.allowedChatIds.length, chat: Boolean(server.chat) });
}

/** Deja de aceptar pedidos, termina los que están en curso y sale; a los 10 s sale igual. */
function shutdown(signal: string): void {
  logger.info("shutting down", { signal });
  periodic.stop();
  stopTelegram?.();
  void server.routines?.close();
  // Espera lo que ya salió hacia una red, para guardar cómo terminó.
  const executions = server.executor.stop().then(() => connectorHub.close());
  server.close(() => void executions.then(() => process.exit(0)));
  server.closeIdleConnections();
  setTimeout(() => {
    logger.warn("forced exit after timeout");
    process.exit(1);
  }, 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// Un error inesperado se registra con contexto en vez de tumbar el contenedor en silencio.
process.on("unhandledRejection", (reason) => {
  logger.error("unhandled rejection", { error: reason });
});
