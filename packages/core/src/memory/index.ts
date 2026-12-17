import fs from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { readJsonFile } from "../storage/index.js";

/**
 * Búsqueda en todo lo que el asistente sabe de la persona: recuerdos, notas,
 * registro diario y conversaciones de chat y voz. Usa un índice FTS5 de SQLite
 * en `<storageDir>/memory-index.sqlite` que se pone al día antes de cada
 * búsqueda, leyendo solo lo que cambió desde la vez anterior.
 *
 * Es híbrida en el sentido de que mezcla relevancia léxica (BM25, sin tildes
 * ni mayúsculas, con prefijos) con lo reciente y con el tipo de dato. No usa
 * embeddings: no hay modelo de vectores ni red de por medio.
 */

export const MEMORY_KINDS = ["fact", "journal", "note", "conversation"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export type MemoryHit = {
  kind: MemoryKind;
  /** Id del recuerdo, nota, entrada del registro o conversación. */
  ref: string;
  /** Fragmento con las palabras encontradas entre corchetes. */
  excerpt: string;
  /** Fecha ISO del dato (en una conversación, su última actividad). */
  at: string;
  /** Canal de la conversación (chat o voice) o, en un recuerdo, su estado. */
  channel?: string;
  title?: string;
  score: number;
};

export type MemorySearchOptions = {
  limit?: number | undefined;
  kinds?: readonly MemoryKind[] | undefined;
};

export type MemoryIndexOptions = {
  storageDir: string;
  now?: () => Date;
};

const KIND_WEIGHT: Record<MemoryKind, number> = { fact: 1.3, journal: 1.15, note: 1, conversation: 0.9 };
/** Días en que lo reciente pierde la mitad de su ventaja. */
const RECENCY_HALF_LIFE_DAYS = 30;
const MAX_TERMS = 12;
/** Un texto largo (una nota) se parte en trozos para que el fragmento citado sea útil. */
const CHUNK = 2000;
const MAX_CHUNKS = 10;

// Palabras demasiado comunes para buscar en español (sin tildes, como el índice).
const STOPWORDS = new Set(
  (
    "a al algo ante antes como con contra cual cuando de del desde donde dos el ella ellas ellos en entre era es esa ese eso esta este esto " +
    "fue ha hay la las le les lo los mas me mi mis muy nada ni no nos o otra otro para pero poco por porque que quien se ser si sin sobre " +
    "son su sus tambien te tengo ti tu tus un una uno unos y ya yo dije dijo dijiste habiamos hablamos sabes recuerdas recordas acordas acuerdas"
  ).split(" "),
);

type Row = { kind: string; ref: string; at: string; channel: string | null; title: string | null; excerpt: string; rank: number };
type Doc = { kind: MemoryKind; ref: string; at: string; channel?: string | undefined; title?: string | undefined; text: string };

/** Palabras de la consulta, sin tildes ni palabras vacías, listas para FTS5. */
export function queryTerms(query: string): string[] {
  const words = query
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
  return [...new Set(words)].slice(0, MAX_TERMS);
}

export class MemoryIndex {
  private readonly storageDir: string;
  private readonly dbPath: string;
  private readonly now: () => Date;
  private db: DatabaseSync | undefined;

  constructor(options: MemoryIndexOptions) {
    this.storageDir = options.storageDir;
    this.dbPath = path.join(options.storageDir, "memory-index.sqlite");
    this.now = options.now ?? (() => new Date());
  }

  async search(query: string, options: MemorySearchOptions = {}): Promise<MemoryHit[]> {
    const terms = queryTerms(query);
    if (terms.length === 0) return [];
    const db = await this.open();
    await this.sync(db);
    const limit = Math.min(Math.max(options.limit ?? 8, 1), 30);
    const kinds = options.kinds?.length ? options.kinds : MEMORY_KINDS;
    const match = terms.map((t) => `"${t}"*`).join(" OR ");
    const rows = db
      .prepare(
        `SELECT kind, ref, at, channel, title, snippet(docs, 0, '[', ']', '…', 20) AS excerpt, bm25(docs) AS rank
         FROM docs WHERE docs MATCH ? AND kind IN (${kinds.map(() => "?").join(",")})
         ORDER BY rank LIMIT 200`,
      )
      .all(match, ...kinds) as Row[];

    const nowMs = this.now().getTime();
    const best = new Map<string, MemoryHit>();
    for (const row of rows) {
      const kind = row.kind as MemoryKind;
      const ageDays = Math.max(0, (nowMs - Date.parse(row.at)) / 86_400_000) || 0;
      const recency = 1 / (1 + ageDays / RECENCY_HALF_LIFE_DAYS);
      // bm25 de SQLite es negativo (más bajo, más relevante) y tiende a 0 cuando
      // la palabra está en casi todo; la base de 1 deja que decida lo reciente.
      const score = (1 + Math.max(0, -row.rank)) * (0.6 + 0.4 * recency) * KIND_WEIGHT[kind];
      const key = `${kind}:${row.ref}`;
      const current = best.get(key);
      if (current && current.score >= score) continue;
      best.set(key, {
        kind,
        ref: row.ref,
        excerpt: row.excerpt,
        at: row.at,
        ...(row.channel ? { channel: row.channel } : {}),
        ...(row.title ? { title: row.title } : {}),
        score: Math.round(score * 1000) / 1000,
      });
    }
    return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /** Cierra la base; la próxima búsqueda la vuelve a abrir. */
  close(): void {
    this.db?.close();
    this.db = undefined;
  }

  private async open(): Promise<DatabaseSync> {
    if (this.db) return this.db;
    await fs.mkdir(this.storageDir, { recursive: true });
    // Se carga recién acá para que quien no busca no cargue SQLite.
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(this.dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(
        text, kind UNINDEXED, ref UNINDEXED, src UNINDEXED, at UNINDEXED, channel UNINDEXED, title UNINDEXED,
        tokenize = 'unicode61 remove_diacritics 2'
      );
      CREATE TABLE IF NOT EXISTS sources (key TEXT PRIMARY KEY, sig TEXT NOT NULL);
    `);
    this.db = db;
    return db;
  }

  /** Pone al día el índice con lo que cambió en el almacenamiento. */
  private async sync(db: DatabaseSync): Promise<void> {
    const changes: { key: string; sig: string | null; docs: Doc[] }[] = [];

    for (const [key, file, read] of [
      ["planner:memory", "memory.json", readFacts],
      ["planner:notes", "notes.json", readNotes],
      ["planner:journal", "journal.json", readJournal],
    ] as const) {
      const full = path.join(this.storageDir, "assistant", file);
      const sig = await fileSignature(full);
      if (sig === this.storedSig(db, key)) continue;
      changes.push({ key, sig, docs: sig ? read(await readJsonFile<unknown>(full, null)) : [] });
    }

    const convDir = path.join(this.storageDir, "conversations");
    const index = await readJsonFile<unknown>(path.join(convDir, "index.json"), []);
    const listed = new Map<string, string>();
    for (const entry of Array.isArray(index) ? index : []) {
      const e = entry as Record<string, unknown>;
      if (typeof e.id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/.test(e.id) && typeof e.updatedAt === "string") {
        listed.set(e.id, e.updatedAt);
      }
    }
    const stored = db.prepare("SELECT key, sig FROM sources WHERE key LIKE 'conv:%'").all() as { key: string; sig: string }[];
    for (const { key } of stored) {
      if (!listed.has(key.slice(5))) changes.push({ key, sig: null, docs: [] });
    }
    const storedSigs = new Map(stored.map((s) => [s.key, s.sig]));
    for (const [id, updatedAt] of listed) {
      const key = `conv:${id}`;
      if (storedSigs.get(key) === updatedAt) continue;
      const record = await readJsonFile<unknown>(path.join(convDir, `${id}.json`), null);
      changes.push({ key, sig: record ? updatedAt : null, docs: record ? readConversation(record) : [] });
    }

    if (changes.length === 0) return;
    const remove = db.prepare("DELETE FROM docs WHERE src = ?");
    const insert = db.prepare("INSERT INTO docs (text, kind, ref, src, at, channel, title) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const setSig = db.prepare("INSERT INTO sources (key, sig) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET sig = excluded.sig");
    const dropSig = db.prepare("DELETE FROM sources WHERE key = ?");
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const change of changes) {
        remove.run(change.key);
        for (const doc of change.docs) {
          for (let i = 0; i < Math.min(doc.text.length, CHUNK * MAX_CHUNKS); i += CHUNK) {
            insert.run(doc.text.slice(i, i + CHUNK), doc.kind, doc.ref, change.key, doc.at, doc.channel ?? null, doc.title ?? null);
          }
        }
        if (change.sig) setSig.run(change.key, change.sig);
        else dropSig.run(change.key);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  private storedSig(db: DatabaseSync, key: string): string | null {
    const row = db.prepare("SELECT sig FROM sources WHERE key = ?").get(key) as { sig: string } | undefined;
    return row?.sig ?? null;
  }
}

async function fileSignature(file: string): Promise<string | null> {
  try {
    const stat = await fs.stat(file);
    return `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  } catch {
    return null;
  }
}

function items(data: unknown): Record<string, unknown>[] {
  const list = (data as { items?: unknown } | null)?.items;
  return Array.isArray(list) ? list.filter((i): i is Record<string, unknown> => typeof i === "object" && i !== null) : [];
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

function readFacts(data: unknown): Doc[] {
  return items(data).flatMap((m) => {
    const id = str(m.id);
    const text = str(m.text);
    const at = str(m.updatedAt) ?? str(m.createdAt);
    if (!id || !text || !at) return [];
    return [{ kind: "fact", ref: id, at, channel: m.status === "inferred" ? "inferido" : "confirmado", text }];
  });
}

function readNotes(data: unknown): Doc[] {
  return items(data).flatMap((n) => {
    const id = str(n.id);
    const at = str(n.updatedAt) ?? str(n.createdAt);
    const title = str(n.title);
    const body = [title, str(n.body), Array.isArray(n.tags) ? n.tags.filter((t) => typeof t === "string").join(" ") : undefined]
      .filter(Boolean)
      .join("\n");
    if (!id || !at || !body) return [];
    return [{ kind: "note", ref: id, at, title, text: body }];
  });
}

function readJournal(data: unknown): Doc[] {
  return items(data).flatMap((e) => {
    const id = str(e.id);
    const text = str(e.text);
    const at = str(e.createdAt);
    if (!id || !text || !at) return [];
    return [{ kind: "journal", ref: id, at, text }];
  });
}

/** Solo lo que dijo la persona y el texto de las respuestas; nunca resultados de herramientas. */
function readConversation(data: unknown): Doc[] {
  const record = data as Record<string, unknown>;
  const id = str(record.id);
  const at = str(record.updatedAt) ?? str(record.createdAt);
  if (!id || !at || !Array.isArray(record.messages)) return [];
  const channel = str(record.channel);
  // Una rutina corre sin la persona: su conversación no es algo que ella haya dicho.
  if (channel === "routine") return [];
  const title = str(record.title);
  const docs: Doc[] = [];
  for (const message of record.messages) {
    const m = message as Record<string, unknown>;
    if ((m.role !== "user" && m.role !== "assistant") || !str(m.content)) continue;
    const who = m.role === "user" ? "Persona" : "Asistente";
    docs.push({ kind: "conversation", ref: id, at, channel, title, text: `${who}: ${m.content as string}` });
  }
  return docs;
}
