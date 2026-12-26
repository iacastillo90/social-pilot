import {
  ActionService,
  createApprovalsStore,
  createAuditLog,
  createDeviceRegistry,
  createLogger,
  parseLogLevel,
  createPlanner,
  createQuotaStore,
  decodeWithFfmpeg,
  loadConfig,
  SPEECH_SAMPLE_RATE,
  TRANSCRIBE_TICKET_SUBJECT,
  verifyAccessTicket,
} from '@social-pilot/core';
import { VoiceBackend } from '@social-pilot/voice-backend';

import { createAnnouncer, offlineNotice } from './announce.js';
import { createDeviceApprovals } from './approvals.js';
import { workingFillerFromEnv } from './filler.js';
import { quickIntentsFromEnv } from './quick-intents.js';
import { loadSilero, loadVoiceServerRuntimeConfig, resolveVoiceServerSecrets, VOICE_TICKET_SUBJECT } from './runtime.js';
import { createVoiceServer } from './server.js';

const PENDING_POLL_MS = 10_000;
const REVOKED_POLL_MS = 10_000;
const REMINDERS_POLL_MS = 30_000;
/** Cuánto adelante guarda el equipo: alcanza para una noche o un fin de semana corto sin red. */
const REMINDERS_AHEAD_MS = 48 * 3_600_000;


const logger = createLogger({ service: 'voice', level: parseLogLevel(process.env.LOG_LEVEL) });

async function main(): Promise<void> {
  const config = loadVoiceServerRuntimeConfig();
  const secrets = await resolveVoiceServerSecrets(process.env, loadConfig().storageDir);

  const backend = new VoiceBackend(
    {
      mcp: {
        transport: 'http',
        httpUrl: config.mcpHttpUrl,
        ...(secrets.mcpAuthToken ? { authToken: secrets.mcpAuthToken } : {}),
      },
    },
    { logger: logger.child({ component: 'backend' }) },
  );

  // Antes de `initialize`, que arranca whisper-server: una señal temprana lo dejaría huérfano.
  const cleanups: (() => void | Promise<void>)[] = [() => backend.shutdown()];
  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) process.exit(1); // Segunda señal: salir ya.
    shuttingDown = true;
    logger.info('shutting down', { signal });
    try {
      for (const cleanup of cleanups.reverse()) await cleanup();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await backend.initialize();

  // Cada ESP32 puede tener su propio token (Ajustes > Dispositivos); el token compartido sigue sirviendo.
  const devices = createDeviceRegistry();
  // Un dispositivo registrado ve la cola de aprobación y aprueba con su botón (la
  // persona lo aprieta después de oír qué es). Queda auditado con su nombre.
  const approvalsStore = createApprovalsStore();
  const approvals = createDeviceApprovals({
    approvalsStore,
    service: new ActionService({ approvalsStore, auditLog: createAuditLog(), quotaStore: createQuotaStore() }),
    devices,
  });
  const planner = createPlanner();
  const silero = loadSilero(config.vad, logger);
  const server = createVoiceServer({
    silero,
    approvals,
    verifyDeviceToken: async (token, firmware) => {
      const device = await devices.verify(token);
      if (device) await devices.touch(device.id, firmware).catch(() => undefined);
      return device;
    },
    isDeviceActive: async (id) => (await devices.list()).some((device) => device.id === id),
    port: config.port,
    host: config.host,
    authToken: secrets.authToken,
    allowedOrigins: config.allowedOrigins,
    sttChunkMs: config.sttChunkMs,
    playbackLeadMs: config.playbackLeadMs,
    // Atajo sin LLM para órdenes frecuentes y frase corta mientras trabaja (VOICE_QUICK_INTENTS / VOICE_FILLER).
    quickIntents: quickIntentsFromEnv(process.env, loadConfig().timezone),
    workingFiller: workingFillerFromEnv(process.env),
    maxSessions: config.maxSessions,
    maxConcurrentTranscriptions: config.maxConcurrentTranscriptions,
    // El dashboard entra con un pase corto que firma la API con el mismo secreto.
    ...(secrets.authToken
      ? {
          verifyTicket: (ticket: string) =>
            verifyAccessTicket(secrets.authToken as string, ticket)?.sub === VOICE_TICKET_SUBJECT,
          // Notas de voz de Telegram: la API las manda con otro pase corto del mismo secreto.
          transcribeFile: {
            authorize: (ticket: string) => verifyAccessTicket(secrets.authToken as string, ticket)?.sub === TRANSCRIBE_TICKET_SUBJECT,
            run: async (audio: Buffer, signal: AbortSignal) =>
              (await backend.transcribeAudio(await decodeWithFfmpeg(audio, signal), SPEECH_SAMPLE_RATE, signal)).text,
          },
        }
      : {}),
    processAudio: async (audio, session, { signal }) => {
      const result = await backend.transcribeAudio(audio, session.sampleRate, signal);
      return result.text;
    },
    // Una conversación por conexión (el dashboard puede seguir la del chat abierto).
    respond: async (text, session, { signal, onText, onEvent, confirmation, tools }) =>
      backend.respond(text, { conversationId: session.conversationId, signal, onText, onEvent, confirmation, tools }),
    // El equipo guarda los próximos recordatorios y, sin conexión, suena una campana a la hora.
    reminders: () => planner.reminders.upcoming({ withinMs: REMINDERS_AHEAD_MS, max: 16 }),
    onRemindersFired: async (fired) => {
      await planner.notifications.markDelivered('voice', fired);
      const texts = new Set<string>();
      for (const item of fired) {
        const reminder = await planner.reminders.get(item.reminderId).catch(() => null);
        if (reminder) texts.add(reminder.text);
      }
      return offlineNotice([...texts]);
    },
    speak: async (text, _session, options) => {
      await backend.synthesize(text, options);
    },
    onSessionEnd: (session) => backend.endConversation(session.id),
    onMetrics: (m, session) =>
      logger.info('turn metrics', {
        client: session.client,
        deviceId: session.deviceId,
        sttMs: m.sttMs,
        sttChunks: m.sttChunks,
        firstTextMs: m.firstTextMs,
        firstAudioMs: m.firstAudioMs,
        totalMs: m.totalMs,
      }),
    logger,
  });

  cleanups.push(() => server.stop());
  await server.start();
  logger.info('listening', { vad: silero ? 'silero' : 'energy', url: `ws://${config.host}:${config.port}`, auth: secrets.description });

  // Los recordatorios que vencen (los dispara el scheduler de la API) se dicen en
  // voz alta en los dispositivos conectados. Solo se reclaman si hay a quién decírselos.
  const announceDue = createAnnouncer({
    canAnnounce: () => server.canAnnounce(),
    claim: () => planner.notifications.claim('voice'),
    announce: (id, text, reminderId) => server.announce(id, text, reminderId),
  });
  const announcer = setInterval(() => {
    announceDue().catch((error: unknown) => logger.error('announcements failed', { error }));
  }, Math.max(1000, config.announceIntervalMs));
  announcer.unref();
  cleanups.push(() => clearInterval(announcer));
  // Primero cómo terminó lo aprobado; después, qué más espera.
  const refreshQueue = () => void server.refreshOutcomes().then(() => server.refreshPending());
  cleanups.push(approvalsStore.watch(refreshQueue));
  const pendingWatcher = setInterval(refreshQueue, PENDING_POLL_MS);
  pendingWatcher.unref();
  cleanups.push(() => clearInterval(pendingWatcher));
  const revokedWatcher = setInterval(() => void server.dropRevoked(), REVOKED_POLL_MS);
  revokedWatcher.unref();
  cleanups.push(() => clearInterval(revokedWatcher));
  const remindersWatcher = setInterval(() => void server.refreshReminders(), REMINDERS_POLL_MS);
  remindersWatcher.unref();
  cleanups.push(() => clearInterval(remindersWatcher));
}

void main().catch((error: unknown) => {
  logger.error('fatal error', { error });
  process.exit(1);
});
