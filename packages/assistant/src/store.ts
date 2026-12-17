import fs from "node:fs/promises";
import path from "node:path";

import { readJsonFile, withFileLock, writeJsonFile } from "@social-pilot/core";

import { summarize, type ConversationChannel, type ConversationRecord, type ConversationSummary } from "./conversation.js";

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;
const INDEX_FILE = "index.json";

export class ConversationNotFoundError extends Error {
  constructor(id: string) {
    super(`No existe la conversación ${id}.`);
    this.name = "ConversationNotFoundError";
  }
}

export function isValidConversationId(id: string): boolean {
  return ID_PATTERN.test(id);
}

export type ConversationRepositoryOptions = {
  storageDir: string;
  /** Conversaciones que se guardan; al pasarse se borran las más viejas (default 500). */
  maxConversations?: number;
  now?: () => Date;
};

/**
 * Conversaciones guardadas en `<storageDir>/conversations`: un archivo por
 * conversación y un índice para listarlas sin leer todos los historiales.
 * Los ids se validan antes de tocar el disco.
 */
export class ConversationRepository {
  private readonly dir: string;
  private readonly indexPath: string;
  private readonly maxConversations: number;
  private readonly now: () => Date;

  constructor(options: ConversationRepositoryOptions) {
    this.dir = path.join(options.storageDir, "conversations");
    this.indexPath = path.join(this.dir, INDEX_FILE);
    this.maxConversations = options.maxConversations ?? 500;
    this.now = options.now ?? (() => new Date());
  }

  /** Nueva conversación vacía; `id` se acepta para enlazarla a una sesión externa (p. ej. una conexión de voz). */
  newRecord(channel: ConversationChannel, id: string = crypto.randomUUID()): ConversationRecord {
    this.assertId(id);
    const at = this.now().toISOString();
    return { id, channel, title: "", createdAt: at, updatedAt: at, messages: [] };
  }

  async get(id: string): Promise<ConversationRecord | null> {
    if (!isValidConversationId(id)) return null;
    return readJsonFile<ConversationRecord | null>(this.filePath(id), null);
  }

  async require(id: string): Promise<ConversationRecord> {
    const record = await this.get(id);
    if (!record) throw new ConversationNotFoundError(id);
    return record;
  }

  async save(record: ConversationRecord): Promise<void> {
    this.assertId(record.id);
    await writeJsonFile(this.filePath(record.id), record);
    const removed = await withFileLock(this.indexPath, async () => {
      const index = (await this.readIndex()).filter((entry) => entry.id !== record.id);
      index.unshift(summarize(record));
      index.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const keep = index.slice(0, this.maxConversations);
      await writeJsonFile(this.indexPath, keep);
      return index.slice(this.maxConversations).map((entry) => entry.id);
    });
    await Promise.all(removed.map((id) => fs.rm(this.filePath(id), { force: true })));
  }

  async list(
    options: { limit?: number | undefined; channel?: ConversationChannel | undefined; exclude?: readonly ConversationChannel[] | undefined } = {},
  ): Promise<ConversationSummary[]> {
    const index = await this.readIndex();
    const filtered = index.filter(
      (entry) => (!options.channel || entry.channel === options.channel) && !options.exclude?.includes(entry.channel),
    );
    return filtered.slice(0, options.limit ?? 50);
  }

  async delete(id: string): Promise<boolean> {
    if (!isValidConversationId(id)) return false;
    const existed = await withFileLock(this.indexPath, async () => {
      const index = await this.readIndex();
      const next = index.filter((entry) => entry.id !== id);
      if (next.length !== index.length) await writeJsonFile(this.indexPath, next);
      return next.length !== index.length;
    });
    await fs.rm(this.filePath(id), { force: true });
    return existed;
  }

  private async readIndex(): Promise<ConversationSummary[]> {
    const index = await readJsonFile<ConversationSummary[]>(this.indexPath, []);
    return Array.isArray(index) ? index : [];
  }

  private filePath(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }

  private assertId(id: string): void {
    if (!isValidConversationId(id)) throw new Error("Id de conversación inválido.");
  }
}
