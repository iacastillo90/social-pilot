import path from "node:path";

import { loadConfig } from "../config/index.js";
import { readJsonFile, withFileLock, writeJsonFile } from "../storage/index.js";
import type { ActionType } from "../types.js";

export type AuditOutcome =
  | "pending"
  | "approved"
  | "rejected"
  | "edited"
  | "executing"
  | "executed"
  | "blocked_quota"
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
  readAll(): Promise<AuditEvent[]>;
}

/**
 * Registro append-only en audit.json. Cada append relee el archivo bajo lock, así
 * varios procesos (MCP, API, CLI) pueden escribir sin pisarse.
 */
class FileAuditLog implements AuditLog {
  private readonly filePath: string;

  constructor(storageDir: string) {
    this.filePath = path.join(storageDir, "audit.json");
  }

  async append(event: AuditEvent): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const events = await readJsonFile<AuditEvent[]>(this.filePath, []);
      events.push(event);
      await writeJsonFile(this.filePath, events);
    });
  }

  async readAll(): Promise<AuditEvent[]> {
    return readJsonFile<AuditEvent[]>(this.filePath, []);
  }
}

export function createAuditLog(storageDir?: string): AuditLog {
  const dir = storageDir ?? loadConfig().storageDir;
  return new FileAuditLog(dir);
}
