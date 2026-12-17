import crypto from "node:crypto";
import path from "node:path";

import { loadConfig } from "../config/index.js";
import { DraftNotFoundError } from "../errors.js";
import { readJsonFile, withFileLock, writeJsonFile } from "../storage/index.js";

/**
 * Borradores que el asistente entregó al humano y que NO se aplican por API:
 * respuestas a mensajes y cambios de perfil. Se guardan para mostrarlos en el
 * dashboard ("conversaciones" y "cambios de perfil"). El humano los aplica a mano.
 */
export type MessageReplyDraft = {
  id: string;
  kind: "message_reply";
  createdAt: string;
  threadId: string;
  /** Texto de entrada que el agente usó (mensaje recibido o intención). */
  input: string;
  tone?: "neutral" | "warm" | "direct";
  /** Mensaje recibido, si el agente lo entregó, para mostrar el contexto. */
  receivedMessage?: string;
  contactName?: string;
  draft: string;
  /** Cuándo el humano marcó la respuesta como enviada. */
  doneAt?: string;
};

export type ProfileUpdateDraft = {
  id: string;
  kind: "profile_update";
  createdAt: string;
  section: "headline" | "about" | "experience";
  proposedText: string;
  rationale?: string;
  /** Texto que hay hoy en el perfil, si el humano o el agente lo entregó, para comparar. */
  currentText?: string;
  draft: string;
  /** Cuándo el humano marcó el cambio como aplicado en LinkedIn. */
  doneAt?: string;
};

export type DraftRecord = MessageReplyDraft | ProfileUpdateDraft;

type NewDraft =
  | Omit<MessageReplyDraft, "id" | "createdAt">
  | Omit<ProfileUpdateDraft, "id" | "createdAt">;

export interface DraftLog {
  record(draft: NewDraft): Promise<DraftRecord>;
  list(kind?: DraftRecord["kind"]): Promise<DraftRecord[]>;
  /** Marca (o desmarca, para deshacer) un borrador como aplicado a mano por el humano. */
  setDone(id: string, done: boolean): Promise<DraftRecord>;
}

class FileDraftLog implements DraftLog {
  private readonly filePath: string;

  constructor(storageDir: string) {
    this.filePath = path.join(storageDir, "drafts.json");
  }

  async record(draft: NewDraft): Promise<DraftRecord> {
    const record = { ...draft, id: crypto.randomUUID(), createdAt: new Date().toISOString() } as DraftRecord;
    await withFileLock(this.filePath, async () => {
      const drafts = await readJsonFile<DraftRecord[]>(this.filePath, []);
      drafts.push(record);
      await writeJsonFile(this.filePath, drafts);
    });
    return record;
  }

  async list(kind?: DraftRecord["kind"]): Promise<DraftRecord[]> {
    const drafts = await readJsonFile<DraftRecord[]>(this.filePath, []);
    return kind ? drafts.filter((d) => d.kind === kind) : drafts;
  }

  async setDone(id: string, done: boolean): Promise<DraftRecord> {
    return withFileLock(this.filePath, async () => {
      const drafts = await readJsonFile<DraftRecord[]>(this.filePath, []);
      const index = drafts.findIndex((d) => d.id === id);
      const current = drafts[index];
      if (!current) throw new DraftNotFoundError(id);
      const { doneAt: _previous, ...rest } = current;
      void _previous;
      const updated = (done ? { ...rest, doneAt: new Date().toISOString() } : rest) as DraftRecord;
      drafts[index] = updated;
      await writeJsonFile(this.filePath, drafts);
      return updated;
    });
  }
}

export function createDraftLog(storageDir?: string): DraftLog {
  return new FileDraftLog(storageDir ?? loadConfig().storageDir);
}
