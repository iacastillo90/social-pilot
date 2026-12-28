import { assertStrongEnvToken, resolveAccessToken } from "@social-pilot/core";

export const DASHBOARD_TOKEN_FILE = "dashboard.token";

export type DashboardAuth =
  | { mode: "token"; token: string; source: "env" | "file" | "generated"; filePath?: string }
  | { mode: "disabled" };

/**
 * Token del dashboard. Orden: `DASHBOARD_TOKEN`, luego el archivo
 * `dashboard.token` del almacenamiento (se genera al primer arranque).
 * `DASHBOARD_AUTH=off` lo desactiva de forma explícita, solo para desarrollo.
 */
export async function resolveDashboardAuth(env: NodeJS.ProcessEnv, storageDir: string): Promise<DashboardAuth> {
  if (env.DASHBOARD_AUTH?.trim().toLowerCase() === "off") {
    if (env.NODE_ENV === "production") {
      throw new Error("DASHBOARD_AUTH=off no se permite con NODE_ENV=production.");
    }
    return { mode: "disabled" };
  }
  const resolved = await resolveAccessToken({
    envValue: env.DASHBOARD_TOKEN,
    storageDir,
    fileName: DASHBOARD_TOKEN_FILE,
  });
  assertStrongEnvToken("DASHBOARD_TOKEN", resolved, env);
  return { mode: "token", ...resolved };
}

/** Línea de log que dice de dónde salió el token, sin mostrarlo nunca. */
export function describeDashboardAuth(auth: DashboardAuth): string {
  if (auth.mode === "disabled") return "auth DESACTIVADA (DASHBOARD_AUTH=off)";
  if (auth.source === "env") return "auth token (DASHBOARD_TOKEN)";
  const verb = auth.source === "generated" ? "generado en" : "leído de";
  return `auth token ${verb} ${auth.filePath ?? DASHBOARD_TOKEN_FILE}`;
}
