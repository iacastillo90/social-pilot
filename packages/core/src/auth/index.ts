import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/** De dónde salió un token de acceso: variable de entorno, archivo existente o recién generado. */
export type AccessTokenSource = "env" | "file" | "generated";

export type AccessToken = { token: string; source: AccessTokenSource; filePath?: string };

export type ResolveAccessTokenOptions = {
  /** Valor de la variable de entorno; si no está vacío, gana siempre. */
  envValue: string | undefined;
  /** Directorio donde se guarda el archivo del token (el almacenamiento de datos). */
  storageDir: string;
  /** Nombre del archivo, por ejemplo `dashboard.token`. */
  fileName: string;
};

/** Largo mínimo de un token de acceso: menos se puede adivinar probando. */
export const MIN_TOKEN_LENGTH = 16;

/**
 * En producción, un token que la persona puso en una variable de entorno debe
 * tener al menos `MIN_TOKEN_LENGTH` caracteres. El generado ya tiene 43. En
 * desarrollo y pruebas se acepta corto para no estorbar.
 */
export function assertStrongEnvToken(name: string, token: AccessToken, env: NodeJS.ProcessEnv): void {
  if (token.source !== "env" || env.NODE_ENV !== "production") return;
  if (token.token.length < MIN_TOKEN_LENGTH) {
    throw new Error(`${name} es demasiado corto: con NODE_ENV=production necesita al menos ${MIN_TOKEN_LENGTH} caracteres.`);
  }
}

/**
 * Token de acceso de un servicio local. Si la variable de entorno no lo define,
 * se lee de `<storageDir>/<fileName>`; si el archivo no existe se genera uno
 * aleatorio con permisos 600. Así ningún servicio arranca abierto por omisión.
 */
export async function resolveAccessToken(options: ResolveAccessTokenOptions): Promise<AccessToken> {
  const fromEnv = options.envValue?.trim();
  if (fromEnv) return { token: fromEnv, source: "env" };

  const filePath = path.join(options.storageDir, options.fileName);
  const existing = await readTokenFile(filePath);
  if (existing !== undefined) return { token: existing, source: "file", filePath };

  await fs.mkdir(options.storageDir, { recursive: true });
  const token = crypto.randomBytes(32).toString("base64url");
  try {
    await fs.writeFile(filePath, `${token}\n`, { encoding: "utf-8", mode: 0o600, flag: "wx" });
    return { token, source: "generated", filePath };
  } catch (error) {
    // Otro proceso lo creó al mismo tiempo: usar el suyo.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const raced = await readTokenFile(filePath);
    if (raced === undefined) throw new Error(`${options.fileName} existe pero no se pudo leer`);
    return { token: raced, source: "file", filePath };
  }
}

async function readTokenFile(filePath: string): Promise<string | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const token = raw.trim();
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new Error(`${path.basename(filePath)} es demasiado corto: bórralo para generar uno nuevo`);
  }
  return token;
}

/** Compara dos secretos en tiempo constante respecto del contenido. */
export function safeTokenEqual(expected: string, given: string | undefined): boolean {
  if (given === undefined) return false;
  const a = crypto.createHash("sha256").update(expected).digest();
  const b = crypto.createHash("sha256").update(given).digest();
  return crypto.timingSafeEqual(a, b);
}

/** Extrae el token de una cabecera `Authorization: Bearer <token>`. */
export function bearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || undefined;
}

/** Lista separada por comas o espacios, sin vacíos ni duplicados. */
export function parseList(raw: string | undefined): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean))];
}

/** Normaliza un origen (`https://Host:443` → `https://host`); devuelve undefined si no es válido. */
export function normalizeOrigin(origin: string): string | undefined {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.origin.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * Política de origen para servicios locales: una petición sin cabecera Origin
 * (un dispositivo, un cliente CLI, otro contenedor) se acepta; una con Origin
 * solo si está en la lista. Un navegador siempre manda Origin en peticiones
 * entre sitios, así que una página ajena no puede usar el servicio.
 */
export function isOriginAllowed(origin: string | undefined, allowed: readonly string[]): boolean {
  if (origin === undefined) return true;
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  return allowed.some((candidate) => normalizeOrigin(candidate) === normalized);
}

/**
 * Política de Host contra DNS rebinding: el nombre (sin puerto) debe estar en la
 * lista. Una lista vacía desactiva el control.
 */
export function isHostAllowed(host: string | undefined, allowed: readonly string[]): boolean {
  if (allowed.length === 0) return true;
  if (!host) return false;
  const name = hostName(host);
  return allowed.some((candidate) => candidate.toLowerCase() === name);
}

function hostName(host: string): string {
  const value = host.trim().toLowerCase();
  if (value.startsWith("[")) return value.slice(0, value.indexOf("]") + 1);
  const colon = value.lastIndexOf(":");
  return colon === -1 ? value : value.slice(0, colon);
}

/** Archivo del token de los dispositivos de voz, en el almacenamiento de datos. */
export const VOICE_TOKEN_FILE = "voice.token";
/** `sub` de los pases que firma la API para que el dashboard abra el WebSocket de voz. */
export const VOICE_TICKET_SUBJECT = "voice-dashboard";
/** Pase con el que la API pide al servidor de voz que transcriba una nota de voz. */
export const TRANSCRIBE_TICKET_SUBJECT = "voice-transcribe";

/** Pase de corta duración para entrar a un servicio sin entregar su token permanente. */
export type AccessTicket = { sub: string; exp: number };

const TICKET_PREFIX = "v1";
/** Un pase real mide menos de 200 caracteres; más largo no se procesa. */
const MAX_TICKET_LENGTH = 1024;

function ticketSignature(secret: string, body: string): string {
  return crypto.createHmac("sha256", secret).update(`${TICKET_PREFIX}.${body}`).digest("base64url");
}

/**
 * Firma un pase con el secreto del servicio (por ejemplo, `voice.token`). Lo usa
 * el dashboard para abrir el WebSocket de voz: el navegador nunca ve el token
 * del dispositivo y el pase vence solo.
 */
export function createAccessTicket(secret: string, sub: string, ttlMs: number, now = Date.now()): { ticket: string; expiresAt: string } {
  const exp = now + ttlMs;
  const body = Buffer.from(JSON.stringify({ sub, exp } satisfies AccessTicket)).toString("base64url");
  return { ticket: `${TICKET_PREFIX}.${body}.${ticketSignature(secret, body)}`, expiresAt: new Date(exp).toISOString() };
}

/** Verifica un pase: firma en tiempo constante y vencimiento. Devuelve undefined si no vale. */
export function verifyAccessTicket(secret: string, ticket: unknown, now = Date.now()): AccessTicket | undefined {
  if (typeof ticket !== "string" || ticket.length > MAX_TICKET_LENGTH) return undefined;
  const segments = ticket.split(".");
  if (segments.length !== 3) return undefined;
  const [prefix, body, signature] = segments;
  if (prefix !== TICKET_PREFIX || !body || !signature) return undefined;
  if (!safeTokenEqual(ticketSignature(secret, body), signature)) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<AccessTicket>;
    if (typeof parsed.sub !== "string" || typeof parsed.exp !== "number" || parsed.exp <= now) return undefined;
    return { sub: parsed.sub, exp: parsed.exp };
  } catch {
    return undefined;
  }
}
