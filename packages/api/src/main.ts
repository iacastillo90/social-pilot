#!/usr/bin/env node
import { createNetworkPublisherResolver, createPublisherResolver } from "@social-pilot/adapters";
import {
  ActionService,
  checkSecretKey,
  createApprovalsStore,
  createAuditLog,
  createCredentialsStore,
  createDraftLog,
  createPersonaStore,
  createProfileStore,
  createDeviceRegistry,
  createPlanner,
  createQuotaStore,
  loadConfig,
} from "@social-pilot/core";

import { ConversationRepository } from "@social-pilot/assistant";

import { describeDashboardAuth, resolveDashboardAuth } from "./auth.js";
import {
  createApiServer,
  createMediaAccess,
  createMediaStore,
  createTelegramApprovals,
  loadPublicMediaSecret,
  telegramConfigFromEnv,
  withMediaImages,
} from "./index.js";
import { createVoiceSessionIssuer } from "./voice.js";

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "127.0.0.1";
const secretKeyWarning = checkSecretKey(process.env.SOCIAL_PILOT_SECRET_KEY);
if (secretKeyWarning) console.warn(`[social-pilot api] ${secretKeyWarning}`);
const credentials = createCredentialsStore();
const publicUrl = process.env.PUBLIC_URL?.trim() || "http://localhost:5173";
const dashboardAuth = await resolveDashboardAuth(process.env, loadConfig().storageDir);
const authToken = dashboardAuth.mode === "token" ? dashboardAuth.token : undefined;

const mediaStore = createMediaStore();
const profileStore = createProfileStore();
const personaStore = createPersonaStore();
// `createApiHandler` envuelve el publisher para resolver las imágenes del almacén.
const resolvePublisher = createPublisherResolver(credentials);
// Facebook, Instagram, TikTok y WhatsApp. Instagram descarga la imagen desde un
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
const server = createApiServer({
  ...stores,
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
});

server.listen(port, host, () => {
  void logStartup();
});

async function logStartup(): Promise<void> {
  const publisher = await resolvePublisher().catch(() => undefined);
  console.log(
    `[social-pilot api] listening on http://${host}:${port} · storage ${config.storageDir} · ` +
      `media ${mediaStore.mode} · ` +
      `publishing ${publisher ? "enabled" : "disabled (no LinkedIn token)"} · ` +
      describeDashboardAuth(dashboardAuth),
  );
}

// Publica lo que el humano aprobó con hora programada. Revisa cada 30 s.
// Mismo publisher que la API: resuelve las imágenes del almacén de materiales.
const scheduler = new ActionService({
  ...stores,
  resolvePublisher: async () => {
    const publisher = await resolvePublisher();
    return publisher ? withMediaImages(publisher, mediaStore) : undefined;
  },
  resolveNetworkPublisher,
});
const SCHEDULER_MS = Number(process.env.SOCIAL_PILOT_SCHEDULER_MS ?? 30000);
const schedulerTimer = setInterval(() => {
  scheduler
    .executeDue()
    .then((r) => {
      if (r.executed.length) console.log(`[social-pilot api] published ${r.executed.length} scheduled post(s)`);
      for (const f of r.failed) console.error(`[social-pilot api] scheduled post ${f.id} failed: ${f.error}`);
    })
    .catch((error: unknown) => console.error("[social-pilot api] scheduler error:", error));
  // Recordatorios vencidos: dejan un aviso para el dashboard y la voz.
  planner.reminders
    .fireDue()
    .then((fired) => {
      if (fired.length) console.log(`[social-pilot api] fired ${fired.length} reminder(s)`);
    })
    .catch((error: unknown) => console.error("[social-pilot api] reminders error:", error));
}, SCHEDULER_MS);
schedulerTimer.unref();

// Aprobaciones por Telegram: solo con token y listas de chats y usuarios permitidos.
const telegramConfig = telegramConfigFromEnv(process.env);
let stopTelegram: (() => void) | undefined;
if (telegramConfig && "error" in telegramConfig) {
  console.error(`[social-pilot api] Telegram desactivado: ${telegramConfig.error}`);
} else if (telegramConfig) {
  stopTelegram = createTelegramApprovals({
    config: telegramConfig,
    approvalsStore: stores.approvalsStore,
    service: scheduler,
    storageDir: config.storageDir,
    timeZone: config.timezone,
  }).start();
  console.log(`[social-pilot api] Telegram approvals enabled for ${telegramConfig.allowedChatIds.length} chat(s)`);
}

function shutdown(): void {
  clearInterval(schedulerTimer);
  stopTelegram?.();
  server.close(() => process.exit(0));
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

// Un error inesperado se registra con contexto en vez de tumbar el contenedor en silencio.
process.on("unhandledRejection", (reason) => {
  console.error("[social-pilot api] unhandled rejection:", reason);
});
