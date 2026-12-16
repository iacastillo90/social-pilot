import { loadConfig } from '@social-pilot/core';
import { VoiceBackend } from '@social-pilot/voice-backend';

import { loadVoiceServerRuntimeConfig, resolveVoiceServerSecrets } from './runtime.js';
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
    processAudio: async (audio, session) => {
      const result = await backend.transcribeAudio(audio, session.sampleRate);
      return result.text;
    },
    // Una conversación por conexión: dos dispositivos nunca comparten historial.
    respond: async (text, session, { signal }) => backend.respond(text, { conversationId: session.id, signal }),
    speak: async (text, _session, options) => {
      await backend.synthesize(text, options);
    },
    onSessionEnd: (session) => backend.endConversation(session.id),
  });

  await server.start();
  console.log(`[voice-server] WebSocket escuchando en ws://${config.host}:${config.port} (${secrets.description})`);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[voice-server] ${signal}: apagando...`);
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
