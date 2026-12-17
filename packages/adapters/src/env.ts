import { expiryFrom, type CredentialsStore } from "@social-pilot/core";

import type { OfficialApiAdapter } from "./interfaces.js";
import { OfficialApiAdapterImpl } from "./official-api/index.js";

/**
 * Crea el adapter de la API oficial a partir de variables de entorno, o devuelve
 * undefined si no hay token. Nunca simula éxito: sin adapter, ejecutar falla.
 */
export function createPublisherFromEnv(env: NodeJS.ProcessEnv = process.env): OfficialApiAdapter | undefined {
  const accessToken = env.LINKEDIN_ACCESS_TOKEN ?? env.ACCESS_TOKEN;
  if (!accessToken || accessToken.trim() === "") {
    return undefined;
  }
  return new OfficialApiAdapterImpl({
    accessToken,
    ...(env.LINKEDIN_AUTHOR_URN ? { authorUrn: env.LINKEDIN_AUTHOR_URN } : {}),
    ...(env.LINKEDIN_API_VERSION ? { apiVersion: env.LINKEDIN_API_VERSION } : {}),
  });
}

/**
 * Devuelve una función que arma el adapter en cada ejecución. Las credenciales
 * de LinkedIn guardadas desde el dashboard tienen prioridad sobre las variables
 * de entorno. Si el token se renueva, el nuevo se guarda cifrado.
 */
export function createPublisherResolver(
  credentials: CredentialsStore,
  env: NodeJS.ProcessEnv = process.env,
): () => Promise<OfficialApiAdapter | undefined> {
  return async () => {
    const stored = (await credentials.read()).networks.linkedin ?? {};
    if (!stored.accessToken) {
      return createPublisherFromEnv(env);
    }
    return new OfficialApiAdapterImpl({
      accessToken: stored.accessToken,
      ...(stored.refreshToken ? { refreshToken: stored.refreshToken } : {}),
      ...(stored.clientId ? { clientId: stored.clientId } : {}),
      ...(stored.clientSecret ? { clientSecret: stored.clientSecret } : {}),
      ...(stored.authorUrn ? { authorUrn: stored.authorUrn } : {}),
      ...(env.LINKEDIN_API_VERSION ? { apiVersion: env.LINKEDIN_API_VERSION } : {}),
      onTokenRefresh: async (tokens) => {
        const now = Date.now();
        const tokenExpiresAt = expiryFrom(now, tokens.expiresIn);
        const refreshTokenExpiresAt = expiryFrom(now, tokens.refreshExpiresIn);
        await credentials.updateNetwork("linkedin", {
          accessToken: tokens.accessToken,
          ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
          ...(tokenExpiresAt ? { tokenExpiresAt } : {}),
          ...(refreshTokenExpiresAt ? { refreshTokenExpiresAt } : {}),
        });
      },
    });
  };
}
