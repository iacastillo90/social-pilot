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

const MIN_TOKEN_LENGTH = 16;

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
