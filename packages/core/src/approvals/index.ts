import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { loadConfig } from "../config/index.js";
import type { ActionType, PendingActionStatus } from "../types.js";

export type PendingAction = {
  id: string;
  type: ActionType;
  payload: unknown;
  payloadHash: string;
  status: PendingActionStatus;
  createdAt: string;
  expiresAt: string;
};

export type CreatePendingActionInput = {
  type: ActionType;
  payload: unknown;
};

export interface ApprovalsStore {
  create(input: CreatePendingActionInput): Promise<PendingAction>;
  get(id: string): Promise<PendingAction | null>;
  list(status?: PendingActionStatus): Promise<PendingAction[]>;
  approve(id: string): Promise<PendingAction>;
  reject(id: string): Promise<PendingAction>;
  markExecuted(id: string): Promise<PendingAction>;
}

class FileApprovalsStore implements ApprovalsStore {
  private readonly storageDir: string;

  private actions: Map<string, PendingAction> = new Map();
  private readonly lock = new Map<string, boolean>();

  constructor(storageDir: string) {
    this.storageDir = storageDir;
  }

  private computeHash(payload: unknown): string {
    const canonical = JSON.stringify(payload, Object.keys(payload as object).sort());
    return crypto.createHash("sha256").update(canonical).digest("hex");
  }

  private generateId(): string {
    return crypto.randomUUID();
  }

  private async acquireLock(id: string): Promise<boolean> {
    if (this.lock.has(id)) {
      return false;
    }
    this.lock.set(id, true);
    return true;
  }

  private releaseLock(id: string): void {
    this.lock.delete(id);
  }

  private async loadActions(): Promise<void> {
    const filePath = path.join(this.storageDir, "actions.json");
    try {
      const data = await fs.readFile(filePath, "utf-8");
      const actions: PendingAction[] = JSON.parse(data);
      this.actions.clear();
      for (const action of actions) {
        this.actions.set(action.id, action);
      }
    } catch {
      this.actions.clear();
    }
  }

  private async saveActions(): Promise<void> {
    const filePath = path.join(this.storageDir, "actions.json");
    const data = JSON.stringify(Array.from(this.actions.values()), null, 2);
    const tempPath = `${filePath}.tmp`;
    await fs.mkdir(this.storageDir, { recursive: true });
    await fs.writeFile(tempPath, data, "utf-8");
    await fs.rename(tempPath, filePath);
  }

  async create(input: CreatePendingActionInput): Promise<PendingAction> {
    await this.loadActions();

    const now = new Date();
    const config = loadConfig();
    const id = this.generateId();
    const payloadHash = this.computeHash(input.payload);

    const action: PendingAction = {
      id,
      type: input.type,
      payload: input.payload,
      payloadHash,
      status: "pending",
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + config.actionTtlMinutes * 60000).toISOString(),
    };

    this.actions.set(id, action);
    await this.saveActions();

    return action;
  }

  async get(id: string): Promise<PendingAction | null> {
    await this.loadActions();
    return this.actions.get(id) ?? null;
  }

  async list(status?: PendingActionStatus): Promise<PendingAction[]> {
    await this.loadActions();
    const actions = Array.from(this.actions.values());

    if (!status) {
      return actions;
    }

    const now = new Date();
    return actions.filter((a) => {
      if (status === "expired") {
        return a.expiresAt < now.toISOString();
      }
      return a.status === status;
    });
  }

  async approve(id: string): Promise<PendingAction> {
    if (!(await this.acquireLock(id))) {
      throw new Error(`Cannot approve action: action is not in "pending" status`);
    }

    try {
      await this.loadActions();

      const action = this.actions.get(id);
      if (!action) {
        throw new Error(`Action not found: ${id}`);
      }

      if (action.status !== "pending") {
        throw new Error(`Cannot approve action: action is not in "pending" status`);
      }

      const now = new Date();
      if (action.expiresAt < now.toISOString()) {
        throw new Error(`Cannot approve action: action has expired`);
      }

      const updated: PendingAction = { ...action, status: "approved" };
      this.actions.set(id, updated);
      await this.saveActions();

      return updated;
    } finally {
      this.releaseLock(id);
    }
  }

  async reject(id: string): Promise<PendingAction> {
    if (!(await this.acquireLock(id))) {
      throw new Error(`Cannot reject action: action is not in "pending" status`);
    }

    try {
      await this.loadActions();

      const action = this.actions.get(id);
      if (!action) {
        throw new Error(`Action not found: ${id}`);
      }

      if (action.status !== "pending") {
        throw new Error(`Cannot reject action: action is not in "pending" status`);
      }

      const updated: PendingAction = { ...action, status: "rejected" };
      this.actions.set(id, updated);
      await this.saveActions();

      return updated;
    } finally {
      this.releaseLock(id);
    }
  }

  async markExecuted(id: string): Promise<PendingAction> {
    if (!(await this.acquireLock(id))) {
      throw new Error(`Cannot execute action: action is not in "approved" status`);
    }

    try {
      await this.loadActions();

      const action = this.actions.get(id);
      if (!action) {
        throw new Error(`Action not found: ${id}`);
      }

      if (action.status !== "approved") {
        throw new Error(`Cannot execute action: action is not in "approved" status`);
      }

      const updated: PendingAction = { ...action, status: "executed" };
      this.actions.set(id, updated);
      await this.saveActions();

      return updated;
    } finally {
      this.releaseLock(id);
    }
  }
}

export function createApprovalsStore(storageDir?: string): ApprovalsStore {
  const dir = storageDir ?? loadConfig().storageDir;
  return new FileApprovalsStore(dir);
}
