import {
  assertStrongEnvToken,
  parseList,
  resolveAccessToken,
  TRANSCRIBE_TICKET_SUBJECT,
  verifyAccessTicket,
  VOICE_TICKET_SUBJECT,
  VOICE_TOKEN_FILE,
  type Logger,
} from '@social-pilot/core';

import { DEFAULT_PLAYBACK_LEAD_MS } from './playback.js';
import { SileroModel } from './silero.js';

export { VOICE_TICKET_SUBJECT, VOICE_TOKEN_FILE };

export const MCP_HTTP_TOKEN_FILE = 'mcp-http.token';


const VAD_ENGINES = ['silero', 'energy'] as const;

export type VoiceServerRuntimeConfig = {
  port: number;
  host: string;
  mcpHttpUrl: string;
  /** Orígenes de navegador aceptados en el WebSocket; el ESP32 no manda Origin. */
  allowedOrigins: string[];
  /** Trozo mínimo (ms) para transcribir mientras la persona habla; 0 lo desactiva. */
  sttChunkMs: number;
  /** Audio (ms) que el equipo recibe antes de que le toque sonar. */
  playbackLeadMs: number;
  /** Cómo se detecta la voz: con el modelo Silero o solo por energía. */
  vad: (typeof VAD_ENGINES)[number];
  /** Cada cuánto se buscan recordatorios vencidos para decir en voz alta. */
  announceIntervalMs: number;
  /** Conexiones simultáneas aceptadas. */
  maxSessions: number;
  /** Transcripciones a la vez (whisper.cpp usa toda la CPU disponible). */
  maxConcurrentTranscriptions: number;
};

export type VoiceServerSecrets = {
  /** Token que el dispositivo manda en `auth`; undefined solo con VOICE_AUTH=off. */
  authToken: string | undefined;
  /** Token del MCP por HTTP; undefined solo con MCP_HTTP_AUTH=off. */
  mcpAuthToken: string | undefined;
  /** De dónde salió cada token, sin mostrarlos. */
  description: string;
};

function parsePort(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`${name} inválido: ${raw}`);
  }
  return port;
}

/** El ESP32 guarda unos 11 s de audio: con más adelanto se perdería el final de una respuesta larga. */
const MAX_PLAYBACK_LEAD_MS = 5_000;

function parseMs(raw: string | undefined, fallback: number, name: string, max = 60_000): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > max) throw new Error(`${name} inválido: ${raw}`);
  return value;
}

function parseCount(raw: string | undefined, fallback: number, name: string, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`${name} inválido: ${raw}`);
  return value;
}

function parseVad(raw: string | undefined): VoiceServerRuntimeConfig['vad'] {
  const value = raw?.trim().toLowerCase() || 'silero';
  const engine = VAD_ENGINES.find((name) => name === value);
  if (!engine) throw new Error(`VOICE_VAD inválido: ${raw}. Usa ${VAD_ENGINES.join(' o ')}.`);
  return engine;
}

/** El modelo de voz, o undefined para usar el detector por energía: sin modelo el asistente sigue escuchando. */
export function loadSilero(
  engine: VoiceServerRuntimeConfig['vad'],
  logger: Pick<Logger, 'warn'>,
  load: () => SileroModel = () => SileroModel.load(),
): SileroModel | undefined {
  if (engine === 'energy') return undefined;
  try {
    return load();
  } catch (error) {
    logger.warn('silero model unavailable, using the energy detector', { error });
    return undefined;
  }
}

export function loadVoiceServerRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): VoiceServerRuntimeConfig {
  return {
    port: parsePort(env.VOICE_PORT, 8790, 'VOICE_PORT'),
    host: env.VOICE_HOST?.trim() || '0.0.0.0',
    mcpHttpUrl: env.MCP_HTTP_URL?.trim() || 'http://127.0.0.1:8788/mcp',
    allowedOrigins: parseList(env.VOICE_ALLOWED_ORIGINS),
    sttChunkMs: parseMs(env.VOICE_STT_CHUNK_MS, 2000, 'VOICE_STT_CHUNK_MS'),
    playbackLeadMs: parseMs(env.VOICE_PLAYBACK_LEAD_MS, DEFAULT_PLAYBACK_LEAD_MS, 'VOICE_PLAYBACK_LEAD_MS', MAX_PLAYBACK_LEAD_MS),
    vad: parseVad(env.VOICE_VAD),
    announceIntervalMs: parseMs(env.VOICE_ANNOUNCE_MS, 15000, 'VOICE_ANNOUNCE_MS'),
    maxSessions: parseCount(env.VOICE_MAX_SESSIONS, 16, 'VOICE_MAX_SESSIONS', 256),
    maxConcurrentTranscriptions: parseCount(env.VOICE_STT_CONCURRENCY, 2, 'VOICE_STT_CONCURRENCY', 32),
  };
}

function isOff(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === 'off';
}

/**
 * Tokens del servidor de voz. El del dispositivo sale de `VOICE_AUTH_TOKEN` o
 * del archivo `voice.token` (generado al primer arranque); el del MCP, de
 * `MCP_HTTP_TOKEN` o del archivo `mcp-http.token` que comparte con mcp-http.
 * Apagar cualquiera de los dos exige `*_AUTH=off` y no se permite en producción.
 */
export async function resolveVoiceServerSecrets(
  env: NodeJS.ProcessEnv,
  storageDir: string,
): Promise<VoiceServerSecrets> {
  const production = env.NODE_ENV === 'production';
  for (const name of ['VOICE_AUTH', 'MCP_HTTP_AUTH'] as const) {
    if (production && isOff(env[name])) throw new Error(`${name}=off no se permite con NODE_ENV=production.`);
  }

  const device = isOff(env.VOICE_AUTH)
    ? undefined
    : await resolveAccessToken({ envValue: env.VOICE_AUTH_TOKEN, storageDir, fileName: VOICE_TOKEN_FILE });
  const mcp = isOff(env.MCP_HTTP_AUTH)
    ? undefined
    : await resolveAccessToken({ envValue: env.MCP_HTTP_TOKEN, storageDir, fileName: MCP_HTTP_TOKEN_FILE });
  // Igual que DASHBOARD_TOKEN y MCP_HTTP_TOKEN en sus servicios: en producción, nada corto.
  if (device) assertStrongEnvToken('VOICE_AUTH_TOKEN', device, env);
  if (mcp) assertStrongEnvToken('MCP_HTTP_TOKEN', mcp, env);

  const describe = (label: string, token: typeof device, envName: string): string => {
    if (!token) return `${label}: auth DESACTIVADA`;
    return token.source === 'env' ? `${label}: ${envName}` : `${label}: ${token.filePath ?? ''}`;
  };

  return {
    authToken: device?.token,
    mcpAuthToken: mcp?.token,
    description: `${describe('dispositivo', device, 'VOICE_AUTH_TOKEN')} · ${describe('MCP', mcp, 'MCP_HTTP_TOKEN')}`,
  };
}

/**
 * Verificador de pases para un solo uso: el dashboard abre la voz con
 * `voice-dashboard` y la API transcribe notas con `voice-transcribe`. Los dos
 * salen del mismo secreto, así que además de la firma y el vencimiento hay que
 * mirar `sub`: un pase de transcripción no abre una sesión de voz, ni al revés.
 */
export function ticketVerifier(
  secret: string,
  subject: typeof VOICE_TICKET_SUBJECT | typeof TRANSCRIBE_TICKET_SUBJECT,
  now: () => number = Date.now,
): (ticket: string) => boolean {
  return (ticket) => verifyAccessTicket(secret, ticket, now())?.sub === subject;
}
