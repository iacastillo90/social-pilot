import { assertStrongEnvToken, resolveAccessToken } from "@social-pilot/core";

export const MCP_HTTP_TOKEN_FILE = "mcp-http.token";

/** Hosts que siempre acepta el MCP por HTTP: loopback y el nombre del servicio en compose. */
export const DEFAULT_ALLOWED_HOSTS = ["localhost", "127.0.0.1", "[::1]", "mcp-http"] as const;

export type McpHttpAuth = { token: string | undefined; description: string };

/**
 * Token del MCP por HTTP: `MCP_HTTP_TOKEN` o el archivo `mcp-http.token` del
 * almacenamiento, que se genera al primer arranque. El servicio de voz comparte
 * el volumen y lee el mismo archivo. `MCP_HTTP_AUTH=off` lo desactiva, solo en
 * desarrollo.
 */
export async function resolveMcpHttpAuth(env: NodeJS.ProcessEnv, storageDir: string): Promise<McpHttpAuth> {
  if (env.MCP_HTTP_AUTH?.trim().toLowerCase() === "off") {
    if (env.NODE_ENV === "production") throw new Error("MCP_HTTP_AUTH=off no se permite con NODE_ENV=production.");
    return { token: undefined, description: "auth DESACTIVADA (MCP_HTTP_AUTH=off)" };
  }
  const resolved = await resolveAccessToken({ envValue: env.MCP_HTTP_TOKEN, storageDir, fileName: MCP_HTTP_TOKEN_FILE });
  assertStrongEnvToken("MCP_HTTP_TOKEN", resolved, env);
  const description =
    resolved.source === "env" ? "auth token (MCP_HTTP_TOKEN)" : `auth token en ${resolved.filePath ?? MCP_HTTP_TOKEN_FILE}`;
  return { token: resolved.token, description };
}
