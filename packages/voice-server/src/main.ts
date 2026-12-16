import { VoiceBackend } from '@social-pilot/voice-backend';

import { loadVoiceServerRuntimeConfig } from './runtime.js';
import { createVoiceServer } from './server.js';

async function main(): Promise<void> {
  const config = loadVoiceServerRuntimeConfig();

  const backend = new VoiceBackend({
    mcp: {
      transport: 'http',
      httpUrl: config.mcpHttpUrl,
    },
  });
  await backend.initialize();

  const server = createVoiceServer({
    port: config.port,
    host: config.host,
    ...(config.authToken ? { authToken: config.authToken } : {}),
    processAudio: async (audio, session) => {
      const result = await backend.transcribeAudio(audio, session.sampleRate);
      return result.text;
    },
    respond: async (text) => backend.respond(text),
    speak: async (text, _session, options) => {
      await backend.synthesize(text, options);
    },
  });

  await server.start();
  console.log(`[voice-server] WebSocket escuchando en ws://${config.host}:${config.port}`);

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
