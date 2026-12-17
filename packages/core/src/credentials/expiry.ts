import { NETWORKS, TOKEN_EXPIRY_FIELD, type NetworkId } from "./providers.js";

export type TokenState = "ok" | "expiring" | "expired";

export type TokenStatus = {
  network: NetworkId;
  label: string;
  /** Cuándo deja de servir la conexión (ISO 8601). */
  expiresAt: string;
  /** Días enteros que faltan; negativo si ya venció. */
  daysLeft: number;
  state: TokenState;
  /** Qué hacer para renovarla, en una frase. */
  renew: string;
};

/** Con cuántos días de anticipación se avisa. */
export const TOKEN_WARN_DAYS = 7;

const DAY_MS = 86_400_000;
const TOKEN_KEYS = ["accessToken", "pageAccessToken"];

type NetworkValues = Partial<Record<NetworkId, Record<string, string>>>;

/**
 * Estado de vencimiento de cada red conectada que tiene una fecha conocida. Con
 * LinkedIn, si hay refresh token y se sabe cuándo vence, cuenta ese: el token de
 * acceso se renueva solo hasta entonces. Las redes sin fecha no aparecen.
 */
export function tokenStatuses(networks: NetworkValues, now: Date = new Date(), warnDays = TOKEN_WARN_DAYS): TokenStatus[] {
  const out: TokenStatus[] = [];
  for (const definition of NETWORKS) {
    const values = networks[definition.id];
    if (!values || !TOKEN_KEYS.some((key) => values[key])) continue;

    const refreshExpiry = definition.id === "linkedin" && values.refreshToken ? values.refreshTokenExpiresAt : undefined;
    const raw = refreshExpiry ?? values[TOKEN_EXPIRY_FIELD];
    const time = raw ? Date.parse(raw) : Number.NaN;
    if (Number.isNaN(time)) continue;

    const daysLeft = Math.floor((time - now.getTime()) / DAY_MS);
    const state: TokenState = time <= now.getTime() ? "expired" : daysLeft < warnDays ? "expiring" : "ok";
    out.push({
      network: definition.id,
      label: definition.label,
      expiresAt: new Date(time).toISOString(),
      daysLeft,
      state,
      renew:
        definition.id === "linkedin"
          ? "Usa Conectar con LinkedIn en Ajustes > Conexiones."
          : `Genera un token nuevo de ${definition.label}, pégalo en Ajustes > Conexiones y actualiza la fecha.`,
    });
  }
  return out;
}

/**
 * Fecha de vencimiento (ISO 8601) a partir del momento en que se emitió el token y
 * de los segundos que dura, como los da OAuth en `expires_in`. Sin un número
 * válido devuelve null.
 */
export function expiryFrom(issuedAtMs: number, seconds: unknown): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(issuedAtMs + seconds * 1000).toISOString();
}

/** Aviso en una frase para una conexión que vence pronto o ya venció. */
export function tokenWarning(status: TokenStatus): string | null {
  if (status.state === "ok") return null;
  if (status.state === "expired") return `La conexión con ${status.label} venció: no se puede publicar ahí. ${status.renew}`;
  const when = status.daysLeft <= 0 ? "hoy" : status.daysLeft === 1 ? "mañana" : `en ${status.daysLeft} días`;
  return `La conexión con ${status.label} vence ${when}. ${status.renew}`;
}
