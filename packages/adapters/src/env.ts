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
  });
}
