import crypto from "node:crypto";
import { unwatchFile, watchFile } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * Serializa un valor JSON con las claves de cada objeto ordenadas, a cualquier
 * profundidad. Dos payloads con el mismo contenido producen siempre el mismo texto.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
  return `{${entries.join(",")}}`;
}

/** SHA-256 hex del JSON canónico del payload. */
export function computePayloadHash(payload: unknown): string {
  return crypto.createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

export async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const data = await fs.readFile(filePath, "utf-8");
    return JSON.parse(data) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return fallback;
    }
    throw error;
  }
}

/**
 * Escritura atómica y durable: archivo temporal único, fsync, rename y fsync de la
 * carpeta. Un corte de luz deja el archivo viejo o el nuevo, nunca uno vacío.
 */
export async function writeJsonFile(filePath: string, value: unknown): Promise<void> {
  await writeTextFile(filePath, JSON.stringify(value, null, 2));
}

/** Igual que `writeJsonFile`, para un texto ya armado (por ejemplo, YAML). */
export async function writeTextFile(filePath: string, text: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const handle = await fs.open(tempPath, "w", 0o600);
  try {
    await handle.writeFile(text, "utf-8");
    await handle.sync();
  } catch (error) {
    await handle.close();
    await fs.rm(tempPath, { force: true });
    throw error;
  }
  await handle.close();
  await fs.rename(tempPath, filePath);
  await syncDir(dir);
}

/** fsync de una carpeta para que el rename sobreviva a un corte. Windows no lo permite. */
async function syncDir(dir: string): Promise<void> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(dir, "r");
    await handle.sync();
  } catch {
    // Sin soporte para abrir carpetas (Windows): el rename ya es atómico.
  } finally {
    await handle?.close();
  }
}

const LOCK_STALE_MS = 30_000;
const LOCK_RETRY_MS = 20;
const LOCK_TIMEOUT_MS = 10_000;

/**
 * Exclusión mutua entre procesos (servidor MCP, API del dashboard, CLI) sobre un
 * archivo de datos. Usa un lockfile creado con O_EXCL. Un lock más viejo que
 * LOCK_STALE_MS se considera abandonado (proceso caído) y se reemplaza.
 */
export async function withFileLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const lockPath = `${filePath}.lock`;
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  const started = Date.now();

  for (;;) {
    try {
      const handle = await fs.open(lockPath, "wx");
      await handle.writeFile(String(process.pid));
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      const stat = await fs.stat(lockPath).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
        await fs.rm(lockPath, { force: true });
        continue;
      }
      if (Date.now() - started > LOCK_TIMEOUT_MS) {
        throw new Error(`Timed out waiting for lock on ${path.basename(filePath)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
  }

  try {
    return await fn();
  } finally {
    await fs.rm(lockPath, { force: true });
  }
}

/**
 * Llama a `onChange` cuando otro proceso (o este) cambia el archivo. Mira la fecha
 * del archivo en vez de usar inotify, que no llega en todos los volúmenes de Docker.
 */
export function watchDataFile(filePath: string, onChange: () => void, intervalMs = 500): () => void {
  const listener = () => onChange();
  watchFile(filePath, { interval: intervalMs, persistent: false }, listener);
  return () => unwatchFile(filePath, listener);
}

/** Comprueba que la carpeta de datos acepta escrituras durables (para /api/ready). */
export async function probeStorage(storageDir: string): Promise<void> {
  const probe = path.join(storageDir, `.ready-probe.${process.pid}.json`);
  await writeJsonFile(probe, { at: new Date().toISOString() });
  await fs.rm(probe, { force: true });
}
