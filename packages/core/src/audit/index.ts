import fs from "node:fs/promises";
import path from "node:path";

import { loadConfig } from "../config/index.js";
import { readJsonFile, withFileLock } from "../storage/index.js";
import type { ActionType } from "../types.js";

export type AuditOutcome =
  | "pending"
  | "approved"
  | "rejected"
  | "edited"
  | "executing"
  | "executed"
  | "blocked_quota"
  | "retry"
  | "expired"
  | "error";

export type AuditEvent = {
  timestamp: string;
  actionId: string;
  actionType: ActionType;
  outcome: AuditOutcome;
  detail?: string;
  /** Quién tomó la decisión (approve/reject), para mostrarlo sin interpretar `detail`. */
  actor?: string;
  /** Motivo del rechazo, si el humano eligió uno. */
  reason?: string;
};

export interface AuditLog {
  append(event: AuditEvent): Promise<void>;
  /** Todos los eventos guardados, del más viejo al más nuevo (archivos rotados incluidos). */
  readAll(): Promise<AuditEvent[]>;
  /** Los últimos `limit` eventos, del más viejo al más nuevo. */
  readRecent(limit: number): Promise<AuditEvent[]>;
}

export type AuditLogOptions = {
  /** Tamaño a partir del cual audit.jsonl se rota a audit-<fecha>.jsonl. */
  maxBytes?: number;
  /** Cuántos archivos rotados se conservan; los más viejos se borran. */
  keepFiles?: number;
};

export const AUDIT_DEFAULTS = { maxBytes: 5 * 1024 * 1024, keepFiles: 10 } as const;

const CURRENT = "audit.jsonl";
const LEGACY = "audit.json";
// audit-<fecha UTC>-<n>.jsonl: el orden alfabético es el orden en que se rotaron.
const ROTATED = /^audit-\d{8}T\d{9}Z-\d{4}\.jsonl$/;

function parseLines(text: string): AuditEvent[] {
  const events: AuditEvent[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      events.push(JSON.parse(line) as AuditEvent);
    } catch {
      // Una línea cortada por una caída a mitad de escritura: se ignora.
    }
  }
  return events;
}

async function readText(filePath: string): Promise<string> {
  try {
    return await fs.readFile(filePath, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

function stamp(date: Date): string {
  return date.toISOString().replace(/[-:.]/g, "");
}

/**
 * Registro de solo agregado en audit.jsonl: una línea JSON por evento, así cada
 * evento cuesta lo mismo sin importar cuántos haya. Al pasar `maxBytes` el archivo
 * se rota y se conservan los últimos `keepFiles`. Un audit.json del formato
 * anterior se migra la primera vez que se escribe.
 */
class FileAuditLog implements AuditLog {
  private readonly currentPath: string;
  private readonly legacyPath: string;
  private readonly maxBytes: number;
  private readonly keepFiles: number;

  constructor(
    private readonly storageDir: string,
    options: AuditLogOptions = {},
  ) {
    this.currentPath = path.join(storageDir, CURRENT);
    this.legacyPath = path.join(storageDir, LEGACY);
    this.maxBytes = options.maxBytes ?? AUDIT_DEFAULTS.maxBytes;
    this.keepFiles = options.keepFiles ?? AUDIT_DEFAULTS.keepFiles;
  }

  async append(event: AuditEvent): Promise<void> {
    await withFileLock(this.currentPath, async () => {
      await this.migrateLegacy();
      await this.rotateIfNeeded();
      const handle = await fs.open(this.currentPath, "a", 0o600);
      try {
        await handle.appendFile(`${JSON.stringify(event)}\n`, "utf-8");
        await handle.sync();
      } finally {
        await handle.close();
      }
    });
  }

  async readAll(): Promise<AuditEvent[]> {
    const files = await this.rotatedFiles();
    const events: AuditEvent[] = [];
    events.push(...(await readJsonFile<AuditEvent[]>(this.legacyPath, [])));
    for (const name of files) {
      events.push(...parseLines(await readText(path.join(this.storageDir, name))));
    }
    events.push(...parseLines(await readText(this.currentPath)));
    return events;
  }

  async readRecent(limit: number): Promise<AuditEvent[]> {
    const wanted = Math.max(0, Math.floor(limit));
    if (wanted === 0) return [];
    let events = parseLines(await readText(this.currentPath));
    if (events.length < wanted) {
      const older = await this.rotatedFiles();
      for (const name of older.reverse()) {
        events = [...parseLines(await readText(path.join(this.storageDir, name))), ...events];
        if (events.length >= wanted) break;
      }
      if (events.length < wanted) {
        events = [...(await readJsonFile<AuditEvent[]>(this.legacyPath, [])), ...events];
      }
    }
    return events.slice(-wanted);
  }

  /** Archivos rotados, del más viejo al más nuevo (el nombre lleva la fecha). */
  private async rotatedFiles(): Promise<string[]> {
    const names = await fs.readdir(this.storageDir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [] as string[];
      throw error;
    });
    return names.filter((name) => ROTATED.test(name)).sort();
  }

  private async migrateLegacy(): Promise<void> {
    const legacy = await readJsonFile<AuditEvent[] | null>(this.legacyPath, null);
    if (legacy === null) return;
    const existing = await readText(this.currentPath);
    const lines = legacy.map((event) => JSON.stringify(event)).join("\n");
    const merged = lines === "" ? existing : `${lines}\n${existing}`;
    const tempPath = `${this.currentPath}.migrate.tmp`;
    const handle = await fs.open(tempPath, "w", 0o600);
    try {
      await handle.writeFile(merged, "utf-8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tempPath, this.currentPath);
    await fs.rm(this.legacyPath, { force: true });
  }

  private async rotateIfNeeded(): Promise<void> {
    const stat = await fs.stat(this.currentPath).catch(() => null);
    if (!stat || stat.size < this.maxBytes) return;
    const base = `audit-${stamp(new Date())}`;
    let n = 0;
    let name = `${base}-0000.jsonl`;
    while (await fs.stat(path.join(this.storageDir, name)).catch(() => null)) {
      n += 1;
      name = `${base}-${String(n).padStart(4, "0")}.jsonl`;
    }
    await fs.rename(this.currentPath, path.join(this.storageDir, name));
    const rotated = await this.rotatedFiles();
    for (const old of rotated.slice(0, Math.max(0, rotated.length - this.keepFiles))) {
      await fs.rm(path.join(this.storageDir, old), { force: true });
    }
  }
}

export function createAuditLog(storageDir?: string, options: AuditLogOptions = {}): AuditLog {
  const dir = storageDir ?? loadConfig().storageDir;
  return new FileAuditLog(dir, options);
}
