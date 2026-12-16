import { createAccessTicket, resolveAccessToken, VOICE_TICKET_SUBJECT, VOICE_TOKEN_FILE } from "@social-pilot/core";

/** Duración del pase que abre el WebSocket de voz desde el dashboard. */
export const VOICE_TICKET_TTL_MS = 5 * 60_000;

/** Ruta del WebSocket de voz detrás del mismo origen del dashboard (nginx o Vite). */
export const VOICE_WS_PATH = "/voice";

export type VoiceSession = {
  /** Pase corto firmado con el token de voz; null si la voz corre sin auth (solo desarrollo). */
  ticket: string | null;
  expiresAt: string;
  path: string;
};

export type VoiceSessionIssuer = () => Promise<VoiceSession>;

/**
 * Emite pases para que el navegador abra el WebSocket de voz sin conocer el
 * token permanente de los dispositivos. El token se resuelve igual que en el
 * servidor de voz (`VOICE_AUTH_TOKEN` o `voice.token` en el almacenamiento) y
 * solo la primera vez que alguien pide un pase.
 */
export function createVoiceSessionIssuer(
  env: NodeJS.ProcessEnv,
  storageDir: string,
  now: () => number = Date.now,
): VoiceSessionIssuer {
  const off = env.VOICE_AUTH?.trim().toLowerCase() === "off";
  let secret: Promise<string> | undefined;
  return async () => {
    if (off) {
      return { ticket: null, expiresAt: new Date(now() + VOICE_TICKET_TTL_MS).toISOString(), path: VOICE_WS_PATH };
    }
    secret ??= resolveAccessToken({ envValue: env.VOICE_AUTH_TOKEN, storageDir, fileName: VOICE_TOKEN_FILE }).then(
      (resolved) => resolved.token,
    );
    const { ticket, expiresAt } = createAccessTicket(await secret, VOICE_TICKET_SUBJECT, VOICE_TICKET_TTL_MS, now());
    return { ticket, expiresAt, path: VOICE_WS_PATH };
  };
}
