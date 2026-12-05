import fs from "node:fs/promises";
import path from "node:path";

import { loadConfig } from "../config/index.js";
import type { ActionType } from "../types.js";

export type AuditOutcome =
  | "pending"
  | "approved"
  | "rejected"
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
};

export interface AuditLog {
  append(event: AuditEvent): Promise<void>;
  readAll(): Promise<AuditEvent[]>;
}

class FileAuditLog implements AuditLog {
  private readonly storageDir: string;

  private events: AuditEvent[] = [];

  constructor(storageDir: string) {
    this.storageDir = storageDir;
  }

  async append(event: AuditEvent): Promise<void> {
    await fs.mkdir(this.storageDir, { recursive: true });
    this.events.push(event);
    await this.saveEvents();
  }

  private async saveEvents(): Promise<void> {
    const filePath = path.join(this.storageDir, "audit.json");
    const data = JSON.stringify(this.events, null, 2);
    const tempPath = `${filePath}.tmp`;
    await fs.writeFile(tempPath, data, "utf-8");
    await fs.rename(tempPath, filePath);
  }

  async readAll(): Promise<AuditEvent[]> {
    if (this.events.length > 0) {
      return this.events;
    }

    const filePath = path.join(this.storageDir, "audit.json");
    try {
      const data = await fs.readFile(filePath, "utf-8");
      this.events = JSON.parse(data);
      return this.events;
    } catch {
      return [];
    }
  }
}

export function createAuditLog(storageDir?: string): AuditLog {
  const dir = storageDir ?? loadConfig().storageDir;
  return new FileAuditLog(dir);
}
