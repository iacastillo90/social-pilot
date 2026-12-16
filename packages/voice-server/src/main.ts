import { createPlanner, loadConfig, verifyAccessTicket } from '@social-pilot/core';
import { VoiceBackend } from '@social-pilot/voice-backend';

import { loadVoiceServerRuntimeConfig, resolveVoiceServerSecrets, VOICE_TICKET_SUBJECT } from './runtime.js';
import { createVoiceServer } from './server.js';

async function main(): Promise<void> {
  const config = loadVoiceServerRuntimeConfig();
  const secrets = await resolveVoiceServerSecrets(process.env, loadConfig().storageDir);

  const backend = new VoiceBackend({
    mcp: {
      transport: 'http',
      httpUrl: config.mcpHttpUrl,
      ...(secrets.mcpAuthToken ? { authToken: secrets.mcpAuthToken } : {}),
    },
  });
  await backend.initialize();

  const server = createVoiceServer({
    port: config.port,
    host: config.host,
    authToken: secrets.authToken,
    allowedOrigins: config.allowedOrigins,
    sttChunkMs: config.sttChunkMs,
    // El dashboard entra con un pase corto que firma la API con el mismo secreto.
    ...(secrets.authToken
      ? {
          verifyTicket: (ticket: string) =>
            verifyAccessTicket(secrets.authToken as string, ticket)?.sub === VOICE_TICKET_SUBJECT,
        }
      : {}),
    processAudio: async (audio, session, { signal }) => {
      const result = await backend.transcribeAudio(audio, session.sampleRate, signal);
      return result.text;
    },
    // Una conversación por conexión (el dashboard puede seguir la del chat abierto).
    respond: async (text, session, { signal, onText, onEvent, confirmation }) =>
      backend.respond(text, { conversationId: session.conversationId, signal, onText, onEvent, confirmation }),
    speak: async (text, _session, options) => {
      await backend.synthesize(text, options);
    },
    onSessionEnd: (session) => backend.endConversation(session.id),
    onMetrics: (m, session) =>
      console.log(
        `[voice-server] turno ${session.client}/${session.deviceId}: stt ${m.sttMs} ms (${m.sttChunks} trozos) · ` +
          `primer texto ${m.firstTextMs ?? '-'} ms · primer audio ${m.firstAudioMs ?? '-'} ms · total ${m.totalMs} ms`,
      ),
  });

  await server.start();
  console.log(`[voice-server] WebSocket escuchando en ws://${config.host}:${config.port} (${secrets.description})`);

  // Los recordatorios que vencen (los dispara el scheduler de la API) se dicen en
  // voz alta en los dispositivos conectados. Solo se reclaman si hay a quién decírselos.
  const planner = createPlanner();
  const announcer = setInterval(() => {
    if (!server.canAnnounce()) return;
    planner.notifications
      .claim('voice')
      .then(async (pending) => {
        for (const notification of pending) await server.announce(notification.id, `Recordatorio: ${notification.title}`);
      })
      .catch((error: unknown) => console.error('[voice-server] avisos:', error instanceof Error ? error.message : error));
  }, Math.max(1000, config.announceIntervalMs));
  announcer.unref();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[voice-server] ${signal}: apagando...`);
    clearInterval(announcer);
    try {
      await server.stop();
      await backend.shutdown();
    } finally {
      process.exit(0);
    }
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

void main().catch((error: unknown) => {
  console.error('[voice-server] Error fatal:', error instanceof Error ? error.message : error);
  process.exit(1);
});
