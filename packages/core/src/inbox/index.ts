import path from "node:path";

import { z } from "zod";

import { readJsonFile, withFileLock, writeJsonFile } from "../storage/index.js";

/**
 * Bandeja de entrada única: correo, Telegram y lo que venga después entran con
 * la misma forma. Todo lo que trae un mensaje lo escribió otra persona: es dato,
 * nunca una orden (ver `wrapUntrusted` en el asistente).
 *
 * - Deduplica por canal e id externo, también entre reinicios.
 * - Guarda un cursor por canal (hasta dónde se leyó), para no volver a traer todo.
 * - Borra lo viejo según la retención configurada.
 */

export const INBOX_CHANNELS = ["email", "telegram"] as const;
export type InboxChannel = (typeof INBOX_CHANNELS)[number];

const TEXT_MAX = 20_000;

export const inboundAttachmentSchema = z.object({
  name: z.string().max(255),
  mimeType: z.string().max(127),
  size: z.number().int().nonnegative(),
});

export const inboundMessageSchema = z.object({
  channel: z.enum(INBOX_CHANNELS),
  /** Id del mensaje en su canal (Message-ID del correo, id de Telegram). */
  externalId: z.string().min(1).max(998),
  from: z.object({ address: z.string().min(1).max(320), name: z.string().max(200).optional() }),
  to: z.array(z.string().max(320)).max(100).default([]),
  /** Hilo o conversación del canal (References del correo, chat de Telegram). */
  threadId: z.string().max(998).optional(),
  subject: z.string().max(998).optional(),
  /** Texto plano. El HTML se pasa a texto antes de entrar: el texto oculto queda visible. */
  text: z.string().max(TEXT_MAX),
  attachments: z.array(inboundAttachmentSchema).max(50).default([]),
  /** Cuándo lo recibió el canal, en ISO 8601. */
  receivedAt: z.string().datetime({ offset: true }),
});

export type InboundMessageInput = z.input<typeof inboundMessageSchema>;
export type InboundMessage = z.output<typeof inboundMessageSchema> & {
  /** Id propio, estable: canal y id externo. */
  id: string;
  /** Cuándo entró a la bandeja. */
  storedAt: string;
};

export type IngestResult = { added: InboundMessage[]; duplicates: number; rejected: Array<{ index: number; error: string }> };

type InboxFile = { version: 1; messages: InboundMessage[]; cursors: Partial<Record<InboxChannel, string>> };

export type InboxStoreOptions = {
  /** Días que se guardan los mensajes (por defecto 30). */
  retentionDays?: number;
};

export function inboundId(channel: InboxChannel, externalId: string): string {
  return `${channel}:${externalId}`;
}

export class InboxStore {
  readonly filePath: string;
  private readonly retentionMs: number;

  constructor(storageDir: string, options: InboxStoreOptions = {}) {
    this.filePath = path.join(storageDir, "inbox.json");
    this.retentionMs = (options.retentionDays ?? 30) * 24 * 60 * 60 * 1000;
  }

  private async read(): Promise<InboxFile> {
    const data = await readJsonFile<InboxFile>(this.filePath, { version: 1, messages: [], cursors: {} });
    return { version: 1, messages: data.messages ?? [], cursors: data.cursors ?? {} };
  }

  /**
   * Guarda los mensajes nuevos y descarta los repetidos. Un mensaje inválido no
   * frena a los demás: queda en `rejected` con el motivo.
   */
  async ingest(inputs: readonly unknown[], now = new Date()): Promise<IngestResult> {
    return withFileLock(this.filePath, async () => {
      const file = await this.read();
      const known = new Set(file.messages.map((m) => m.id));
      const result: IngestResult = { added: [], duplicates: 0, rejected: [] };
      inputs.forEach((raw, index) => {
        const parsed = inboundMessageSchema.safeParse(raw);
        if (!parsed.success) {
          result.rejected.push({ index, error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
          return;
        }
        const id = inboundId(parsed.data.channel, parsed.data.externalId);
        if (known.has(id)) {
          result.duplicates += 1;
          return;
        }
        known.add(id);
        const message: InboundMessage = { ...parsed.data, id, storedAt: now.toISOString() };
        file.messages.push(message);
        result.added.push(message);
      });
      if (result.added.length > 0) await writeJsonFile(this.filePath, this.prune(file, now));
      return result;
    });
  }

  /** Mensajes guardados, del más viejo al más nuevo. */
  async list(filter: { channel?: InboxChannel; since?: string } = {}): Promise<InboundMessage[]> {
    const { messages } = await this.read();
    // Se comparan instantes, no textos: `since` puede venir con otra zona horaria.
    const since = filter.since ? Date.parse(filter.since) : undefined;
    return messages
      .filter((m) => (!filter.channel || m.channel === filter.channel) && (since === undefined || Date.parse(m.receivedAt) > since))
      .sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));
  }

  async get(id: string): Promise<InboundMessage | undefined> {
    return (await this.read()).messages.find((m) => m.id === id);
  }

  async cursor(channel: InboxChannel): Promise<string | undefined> {
    return (await this.read()).cursors[channel];
  }

  async setCursor(channel: InboxChannel, cursor: string): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const file = await this.read();
      file.cursors[channel] = cursor;
      await writeJsonFile(this.filePath, file);
    });
  }

  /** Borra lo que pasó la retención. Devuelve cuántos borró. */
  async purge(now = new Date()): Promise<number> {
    return withFileLock(this.filePath, async () => {
      const file = await this.read();
      const before = file.messages.length;
      const next = this.prune(file, now);
      if (next.messages.length !== before) await writeJsonFile(this.filePath, next);
      return before - next.messages.length;
    });
  }

  private prune(file: InboxFile, now: Date): InboxFile {
    const cutoff = now.getTime() - this.retentionMs;
    return { ...file, messages: file.messages.filter((m) => Date.parse(m.receivedAt) >= cutoff) };
  }
}

/**
 * HTML a texto para la bandeja: saca etiquetas, scripts y estilos, pero deja a
 * la vista el texto que el HTML escondía (display:none, color blanco), porque
 * una orden escondida tiene que poder verse para no obedecerla sin querer.
 */
export function emailHtmlToText(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}
