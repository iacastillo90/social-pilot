export type VoiceServerRuntimeConfig = {
  port: number;
  host: string;
  authToken?: string;
  mcpHttpUrl: string;
};

function parsePort(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`${name} inválido: ${raw}`);
  }
  return port;
}

export function loadVoiceServerRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): VoiceServerRuntimeConfig {
  const port = parsePort(env.VOICE_PORT, 8790, 'VOICE_PORT');
  const host = env.VOICE_HOST?.trim() || '0.0.0.0';
  const authToken = env.VOICE_AUTH_TOKEN?.trim() || undefined;

  if (env.NODE_ENV === 'production' && !authToken) {
    throw new Error('VOICE_AUTH_TOKEN es obligatorio en producción: el dispositivo debe autenticarse.');
  }

  const mcpHttpUrl = env.MCP_HTTP_URL?.trim() || 'http://127.0.0.1:8788/mcp';

  return {
    port,
    host,
    mcpHttpUrl,
    ...(authToken ? { authToken } : {}),
  };
}
