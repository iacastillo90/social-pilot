import path from "node:path";

import { z } from "zod";

import { loadConfig } from "../config/index.js";
import { readJsonFile, withFileLock, writeJsonFile } from "../storage/index.js";
import { JsonCollection, PlannerNotFoundError } from "./collection.js";
import { addLocalDays, localWeekday, parseDateTime, wallClock } from "./time.js";

export { JsonCollection, PlannerNotFoundError } from "./collection.js";
export * from "./time.js";

/** Dato inválido de una herramienta o del dashboard (fecha que no se entiende, texto vacío). */
export class PlannerInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlannerInputError";
  }
}

const iso = z.string().datetime({ offset: true });

/* ---------- Esquemas ---------- */

export const taskSchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(300),
  notes: z.string().max(4000).optional(),
  due: iso.optional(),
  priority: z.enum(["low", "normal", "high"]).default("normal"),
  status: z.enum(["open", "done"]),
  createdAt: iso,
  updatedAt: iso,
  completedAt: iso.optional(),
});
export type Task = z.infer<typeof taskSchema>;

export const noteSchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(200),
  body: z.string().max(20000),
  tags: z.array(z.string().min(1).max(40)).max(10).default([]),
  createdAt: iso,
  updatedAt: iso,
});
export type Note = z.infer<typeof noteSchema>;

export const REMINDER_REPEATS = ["none", "daily", "weekdays", "weekly"] as const;
export type ReminderRepeat = (typeof REMINDER_REPEATS)[number];

export const reminderSchema = z.object({
  id: z.string(),
  text: z.string().min(1).max(500),
  at: iso,
  repeat: z.enum(REMINDER_REPEATS).default("none"),
  status: z.enum(["scheduled", "done", "cancelled"]),
  createdAt: iso,
  lastFiredAt: iso.optional(),
});
export type Reminder = z.infer<typeof reminderSchema>;

/** Una vez que va a sonar un recordatorio: `id` es `<recordatorio>@<hora ISO>`. */
export type UpcomingReminder = { id: string; reminderId: string; text: string; at: string };

export const eventSchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(300),
  start: iso,
  end: iso.optional(),
  allDay: z.boolean().default(false),
  location: z.string().max(300).optional(),
  notes: z.string().max(4000).optional(),
  createdAt: iso,
  updatedAt: iso,
});
export type CalendarEvent = z.infer<typeof eventSchema>;

export const MEMORY_STATUSES = ["confirmed", "inferred"] as const;

export const memorySchema = z.object({
  id: z.string(),
  text: z.string().min(1).max(500),
  source: z.enum(["user", "assistant"]),
  /**
   * `confirmed`: la persona lo dijo o lo aprobó. `inferred`: el asistente lo dedujo
   * de la conversación y todavía no se lo confirmó; no lo da por cierto.
   */
  status: z.enum(MEMORY_STATUSES).default("confirmed"),
  createdAt: iso,
  updatedAt: iso,
});
export type MemoryEntry = z.infer<typeof memorySchema>;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

/** Bloques fijos que siempre entran al prompt (memoria central, idea de Letta). */
export const MEMORY_BLOCKS = ["persona", "preferencias", "contexto"] as const;
export type MemoryBlockId = (typeof MEMORY_BLOCKS)[number];
export const MEMORY_BLOCK_MAX_CHARS = 1500;

export const memoryBlockSchema = z.object({
  id: z.enum(MEMORY_BLOCKS),
  text: z.string().max(MEMORY_BLOCK_MAX_CHARS),
  updatedBy: z.enum(["user", "assistant"]),
  updatedAt: iso,
});
export type MemoryBlock = z.infer<typeof memoryBlockSchema>;

/** Registro del día: lo que se hizo o decidió, en una línea (idea de OpenClaw). */
export const journalSchema = z.object({
  id: z.string(),
  /** Día local de la persona, AAAA-MM-DD. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  text: z.string().min(1).max(500),
  source: z.enum(["user", "assistant"]),
  createdAt: iso,
});
export type JournalEntry = z.infer<typeof journalSchema>;

export const NOTIFICATION_CHANNELS = ["dashboard", "voice"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_KINDS = ["reminder", "system", "routine"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const notificationSchema = z.object({
  id: z.string(),
  /**
   * `reminder`: un recordatorio de la persona. `system`: un aviso del propio
   * sistema (un token que vence, la revisión periódica). `routine`: el resultado
   * de una rutina o de una tarea en segundo plano.
   */
  kind: z.enum(NOTIFICATION_KINDS),
  title: z.string().min(1).max(500),
  refId: z.string(),
  createdAt: iso,
  /** Si se creó durante las horas de silencio: no se muestra ni se dice antes de esta hora. */
  notBefore: iso.optional(),
  seenAt: iso.optional(),
  /** Canales que ya la mostraron o la dijeron en voz alta. */
  delivered: z.array(z.enum(NOTIFICATION_CHANNELS)).default([]),
});
export type PlannerNotification = z.infer<typeof notificationSchema>;

export const TOOL_DECISIONS = ["allow", "confirm", "deny"] as const;
export type ToolDecisionSetting = (typeof TOOL_DECISIONS)[number];
const toolDecisionsSchema = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/), z.enum(TOOL_DECISIONS));

/** Cuánto recuerda a largo plazo; lo que entra al prompt se corta antes. */
export const MEMORY_MAX_ENTRIES = 200;
/** Líneas del registro diario que se guardan; al pasarse se borran las más viejas. */
export const JOURNAL_MAX_ENTRIES = 3000;

/* ---------- Entradas ---------- */

export type TaskInput = { title: string; notes?: string | undefined; due?: string | undefined; priority?: Task["priority"] | undefined };
export type TaskPatch = {
  title?: string | undefined;
  notes?: string | null | undefined;
  due?: string | null | undefined;
  priority?: Task["priority"] | undefined;
  status?: Task["status"] | undefined;
};
export type NoteInput = { title: string; body?: string | undefined; tags?: string[] | undefined };
export type NotePatch = { title?: string | undefined; body?: string | undefined; tags?: string[] | undefined };
export type ReminderInput = { text: string; at: string; repeat?: ReminderRepeat | undefined };
export type ReminderPatch = { text?: string | undefined; at?: string | undefined; repeat?: ReminderRepeat | undefined };
export type EventInput = {
  title: string;
  start: string;
  end?: string | undefined;
  allDay?: boolean | undefined;
  location?: string | undefined;
  notes?: string | undefined;
};
export type EventPatch = {
  title?: string | undefined;
  start?: string | undefined;
  end?: string | null | undefined;
  allDay?: boolean | undefined;
  location?: string | null | undefined;
  notes?: string | null | undefined;
};

export type PlannerOptions = {
  storageDir?: string | undefined;
  timeZone?: string | undefined;
  now?: (() => Date) | undefined;
};

function clean(text: string | undefined, label: string, max: number): string {
  const value = (text ?? "").trim();
  if (!value) throw new PlannerInputError(`${label} no puede estar vacío.`);
  if (value.length > max) throw new PlannerInputError(`${label} supera ${max} caracteres.`);
  return value;
}

function optionalText(text: string | null | undefined, max: number): string | undefined {
  const value = text?.trim();
  if (!value) return undefined;
  return value.length > max ? value.slice(0, max) : value;
}

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

/** Quita las claves undefined (el esquema usa exactOptionalPropertyTypes). */
function compact<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/**
 * Organizador personal del asistente: tareas, notas, recordatorios, agenda,
 * memoria de largo plazo y avisos. Todo vive en `<storageDir>/assistant/` y
 * lo comparten la API, el MCP por HTTP y la voz.
 */
export class Planner {
  readonly timeZone: string;
  /** Carpeta de almacenamiento (la misma de conversaciones y del índice de memoria). */
  readonly storageDir: string;
  private readonly now: () => Date;
  private readonly taskItems: JsonCollection<Task>;
  private readonly noteItems: JsonCollection<Note>;
  private readonly reminderItems: JsonCollection<Reminder>;
  private readonly eventItems: JsonCollection<CalendarEvent>;
  private readonly memoryItems: JsonCollection<MemoryEntry>;
  private readonly blockItems: JsonCollection<MemoryBlock>;
  private readonly journalItems: JsonCollection<JournalEntry>;
  private readonly notificationItems: JsonCollection<PlannerNotification>;
  private readonly settingsPath: string;

  constructor(options: PlannerOptions = {}) {
    const config = options.storageDir && options.timeZone ? undefined : loadConfig();
    const dir = options.storageDir ?? (config as ReturnType<typeof loadConfig>).storageDir;
    this.timeZone = options.timeZone ?? (config as ReturnType<typeof loadConfig>).timezone;
    this.storageDir = dir;
    this.now = options.now ?? (() => new Date());
    this.taskItems = new JsonCollection(dir, "tasks.json", taskSchema, "tarea");
    this.noteItems = new JsonCollection(dir, "notes.json", noteSchema, "nota");
    this.reminderItems = new JsonCollection(dir, "reminders.json", reminderSchema, "recordatorio");
    this.eventItems = new JsonCollection(dir, "events.json", eventSchema, "evento");
    this.memoryItems = new JsonCollection(dir, "memory.json", memorySchema, "recuerdo", MEMORY_MAX_ENTRIES);
    this.blockItems = new JsonCollection(dir, "memory-blocks.json", memoryBlockSchema, "bloque", MEMORY_BLOCKS.length);
    this.journalItems = new JsonCollection(dir, "journal.json", journalSchema, "registro", JOURNAL_MAX_ENTRIES);
    this.notificationItems = new JsonCollection(dir, "notifications.json", notificationSchema, "aviso", 500);
    this.settingsPath = path.join(dir, "assistant", "settings.json");
  }

  /* ---------- Política de herramientas (Ajustes) ---------- */

  readonly toolDecisions = {
    /** Decisiones que la persona fijó en Ajustes; lo que no está usa el default del asistente. */
    get: async (): Promise<Record<string, ToolDecisionSetting>> => {
      const data = await readJsonFile<{ toolDecisions?: unknown }>(this.settingsPath, {});
      const parsed = toolDecisionsSchema.safeParse(data.toolDecisions ?? {});
      return parsed.success ? parsed.data : {};
    },
    set: async (decisions: Record<string, ToolDecisionSetting>): Promise<Record<string, ToolDecisionSetting>> => {
      const parsed = toolDecisionsSchema.safeParse(decisions);
      if (!parsed.success) throw new PlannerInputError("Decisiones inválidas: cada herramienta va con allow, confirm o deny.");
      await withFileLock(this.settingsPath, async () => {
        const data = await readJsonFile<Record<string, unknown>>(this.settingsPath, {});
        await writeJsonFile(this.settingsPath, { ...data, toolDecisions: parsed.data });
      });
      return parsed.data;
    },
  };

  /** Fecha del modelo o del dashboard a ISO UTC; sin zona se entiende en la hora local. */
  parseDate(value: string, label: string): string {
    const date = parseDateTime(value, this.timeZone);
    if (!date) throw new PlannerInputError(`${label}: "${value}" no es una fecha válida (usá 2026-12-17T09:00 o con zona).`);
    return date.toISOString();
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  /* ---------- Tareas ---------- */

  readonly tasks = {
    list: async (filter: { status?: Task["status"] | "all" | undefined; dueBefore?: string | undefined; limit?: number | undefined } = {}): Promise<Task[]> => {
      const status = filter.status ?? "open";
      const dueBefore = filter.dueBefore ? this.parseDate(filter.dueBefore, "dueBefore") : undefined;
      const rank = { high: 0, normal: 1, low: 2 } as const;
      return (await this.taskItems.list())
        .filter((t) => status === "all" || t.status === status)
        .filter((t) => !dueBefore || (t.due !== undefined && t.due <= dueBefore))
        .sort(
          (a, b) =>
            (a.status === b.status ? 0 : a.status === "open" ? -1 : 1) ||
            // Primero lo que vence antes; sin fecha, al final.
            (a.due === b.due ? 0 : a.due === undefined ? 1 : b.due === undefined ? -1 : a.due < b.due ? -1 : 1) ||
            rank[a.priority] - rank[b.priority] ||
            (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0),
        )
        .slice(0, filter.limit ?? 200);
    },
    get: (id: string) => this.taskItems.require(id),
    create: async (input: TaskInput): Promise<Task> => {
      const at = this.stamp();
      return this.taskItems.insert(
        compact({
          id: JsonCollection.newId("task"),
          title: clean(input.title, "El título", 300),
          notes: optionalText(input.notes, 4000),
          due: input.due ? this.parseDate(input.due, "due") : undefined,
          priority: input.priority ?? "normal",
          status: "open",
          createdAt: at,
          updatedAt: at,
        }) as Task,
      );
    },
    update: async (id: string, patch: TaskPatch): Promise<Task> => {
      const at = this.stamp();
      const due = patch.due === null ? null : patch.due ? this.parseDate(patch.due, "due") : undefined;
      return this.taskItems.update(id, (task) => {
        const status = patch.status ?? task.status;
        return compact({
          ...task,
          title: patch.title !== undefined ? clean(patch.title, "El título", 300) : task.title,
          notes: patch.notes === null ? undefined : patch.notes !== undefined ? optionalText(patch.notes, 4000) : task.notes,
          due: due === null ? undefined : (due ?? task.due),
          priority: patch.priority ?? task.priority,
          status,
          completedAt: status === "done" ? (task.completedAt ?? at) : undefined,
          updatedAt: at,
        }) as Task;
      });
    },
    remove: (id: string) => this.taskItems.remove(id),
  };

  /* ---------- Notas ---------- */

  readonly notes = {
    list: async (limit = 200): Promise<Note[]> =>
      (await this.noteItems.list()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit),
    /** Búsqueda simple sin acentos ni mayúsculas: el título pesa más que el cuerpo y las etiquetas. */
    search: async (query: string, limit = 10): Promise<Note[]> => {
      const words = normalize(query).split(/\s+/).filter(Boolean);
      if (!words.length) return this.notes.list(limit);
      return (await this.noteItems.list())
        .map((note) => {
          const title = normalize(note.title);
          const rest = normalize(`${note.body} ${note.tags.join(" ")}`);
          let score = 0;
          for (const word of words) {
            if (title.includes(word)) score += 3;
            else if (rest.includes(word)) score += 1;
            else return { note, score: 0 };
          }
          return { note, score };
        })
        .filter((hit) => hit.score > 0)
        .sort((a, b) => b.score - a.score || b.note.updatedAt.localeCompare(a.note.updatedAt))
        .slice(0, limit)
        .map((hit) => hit.note);
    },
    get: (id: string) => this.noteItems.require(id),
    create: async (input: NoteInput): Promise<Note> => {
      const at = this.stamp();
      return this.noteItems.insert({
        id: JsonCollection.newId("note"),
        title: clean(input.title, "El título", 200),
        body: (input.body ?? "").trim().slice(0, 20000),
        tags: cleanTags(input.tags),
        createdAt: at,
        updatedAt: at,
      });
    },
    update: async (id: string, patch: NotePatch): Promise<Note> =>
      this.noteItems.update(id, (note) => ({
        ...note,
        title: patch.title !== undefined ? clean(patch.title, "El título", 200) : note.title,
        body: patch.body !== undefined ? patch.body.trim().slice(0, 20000) : note.body,
        tags: patch.tags !== undefined ? cleanTags(patch.tags) : note.tags,
        updatedAt: this.stamp(),
      })),
    remove: (id: string) => this.noteItems.remove(id),
  };

  /* ---------- Recordatorios ---------- */

  readonly reminders = {
    list: async (filter: { status?: Reminder["status"] | "all" | undefined } = {}): Promise<Reminder[]> => {
      const status = filter.status ?? "scheduled";
      return (await this.reminderItems.list())
        .filter((r) => status === "all" || r.status === status)
        .sort((a, b) => a.at.localeCompare(b.at));
    },
    get: (id: string) => this.reminderItems.require(id),
    create: async (input: ReminderInput): Promise<Reminder> => {
      const at = this.parseDate(input.at, "at");
      if (at < this.stamp() && (input.repeat ?? "none") === "none") {
        throw new PlannerInputError("Esa hora ya pasó. Elegí una hora futura para el recordatorio.");
      }
      return this.reminderItems.insert({
        id: JsonCollection.newId("rem"),
        text: clean(input.text, "El texto", 500),
        at,
        repeat: input.repeat ?? "none",
        status: "scheduled",
        createdAt: this.stamp(),
      });
    },
    update: async (id: string, patch: ReminderPatch): Promise<Reminder> => {
      const at = patch.at ? this.parseDate(patch.at, "at") : undefined;
      return this.reminderItems.update(id, (r) => ({
        ...r,
        text: patch.text !== undefined ? clean(patch.text, "El texto", 500) : r.text,
        at: at ?? r.at,
        repeat: patch.repeat ?? r.repeat,
        // Cambiar la hora reactiva un recordatorio que ya sonó.
        status: at && r.status === "done" ? "scheduled" : r.status,
      }));
    },
    cancel: (id: string) => this.reminderItems.update(id, (r) => ({ ...r, status: "cancelled" as const })),
    remove: (id: string) => this.reminderItems.remove(id),
    /**
     * Las próximas veces que van a sonar los recordatorios (con las repeticiones
     * expandidas), en orden. Es lo que el equipo de voz guarda para avisar aunque
     * se quede sin conexión.
     */
    upcoming: async (options: { withinMs?: number; max?: number } = {}): Promise<UpcomingReminder[]> => {
      const now = this.now();
      const stamp = now.toISOString();
      const until = new Date(now.getTime() + (options.withinMs ?? 48 * 3_600_000)).toISOString();
      const max = Math.max(0, Math.min(options.max ?? 16, 100));
      const items: UpcomingReminder[] = [];
      for (const r of await this.reminders.list({ status: "scheduled" })) {
        let at = new Date(r.at);
        // Un recordatorio atrasado lo dispara el servidor; el equipo solo guarda los que vienen.
        while (at.toISOString() <= stamp && r.repeat !== "none") at = nextOccurrence(at, r.repeat, this.timeZone);
        for (let guard = 0; guard < 400 && at.toISOString() > stamp && at.toISOString() <= until; guard++) {
          items.push({ id: `${r.id}@${at.toISOString()}`, reminderId: r.id, text: r.text, at: at.toISOString() });
          if (r.repeat === "none") break;
          at = nextOccurrence(at, r.repeat, this.timeZone);
        }
      }
      return items.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).slice(0, max);
    },
    /**
     * Dispara los recordatorios vencidos: deja un aviso por cada uno y agenda la
     * próxima vez de los que se repiten. Un recordatorio atrasado (el servidor
     * estuvo apagado) suena una sola vez y salta a la próxima fecha futura.
     */
    fireDue: async (): Promise<PlannerNotification[]> => {
      const now = this.now();
      const stamp = now.toISOString();
      const fired = await this.reminderItems.updateWhere(
        (r) => r.status === "scheduled" && r.at <= stamp,
        (r) => {
          if (r.repeat === "none") return { ...r, status: "done" as const, lastFiredAt: stamp };
          let next = new Date(r.at);
          while (next.toISOString() <= stamp) next = nextOccurrence(next, r.repeat, this.timeZone);
          return { ...r, at: next.toISOString(), lastFiredAt: stamp };
        },
      );
      const notifications: PlannerNotification[] = [];
      for (const r of fired) {
        notifications.push(
          await this.notificationItems.insert({
            id: JsonCollection.newId("ntf"),
            kind: "reminder",
            title: r.text,
            refId: r.id,
            createdAt: stamp,
            delivered: [],
          }),
        );
      }
      return notifications;
    },
  };

  /* ---------- Agenda ---------- */

  readonly events = {
    list: async (range: { from?: string | undefined; to?: string | undefined } = {}): Promise<CalendarEvent[]> => {
      const from = range.from ? this.parseDate(range.from, "from") : undefined;
      const to = range.to ? this.parseDate(range.to, "to") : undefined;
      return (await this.eventItems.list())
        .filter((e) => !from || (e.end ?? e.start) >= from)
        .filter((e) => !to || e.start < to)
        .sort((a, b) => a.start.localeCompare(b.start));
    },
    get: (id: string) => this.eventItems.require(id),
    create: async (input: EventInput): Promise<CalendarEvent & { conflicts: CalendarEvent[] }> => {
      const at = this.stamp();
      const start = this.parseDate(input.start, "start");
      const end = input.end ? this.parseDate(input.end, "end") : undefined;
      if (end && end < start) throw new PlannerInputError("El evento termina antes de empezar.");
      const event = await this.eventItems.insert(
        compact({
          id: JsonCollection.newId("evt"),
          title: clean(input.title, "El título", 300),
          start,
          end,
          allDay: input.allDay ?? false,
          location: optionalText(input.location, 300),
          notes: optionalText(input.notes, 4000),
          createdAt: at,
          updatedAt: at,
        }) as CalendarEvent,
      );
      return { ...event, conflicts: await this.conflicts(event) };
    },
    update: async (id: string, patch: EventPatch): Promise<CalendarEvent> => {
      const start = patch.start ? this.parseDate(patch.start, "start") : undefined;
      const end = patch.end === null ? null : patch.end ? this.parseDate(patch.end, "end") : undefined;
      return this.eventItems.update(id, (e) => {
        const next = compact({
          ...e,
          title: patch.title !== undefined ? clean(patch.title, "El título", 300) : e.title,
          start: start ?? e.start,
          end: end === null ? undefined : (end ?? e.end),
          allDay: patch.allDay ?? e.allDay,
          location: patch.location === null ? undefined : patch.location !== undefined ? optionalText(patch.location, 300) : e.location,
          notes: patch.notes === null ? undefined : patch.notes !== undefined ? optionalText(patch.notes, 4000) : e.notes,
          updatedAt: this.stamp(),
        }) as CalendarEvent;
        if (next.end && next.end < next.start) throw new PlannerInputError("El evento termina antes de empezar.");
        return next;
      });
    },
    remove: (id: string) => this.eventItems.remove(id),
  };

  /** Eventos que se pisan con este (un evento sin fin dura una hora). */
  private async conflicts(event: CalendarEvent): Promise<CalendarEvent[]> {
    const span = (e: CalendarEvent): [number, number] => {
      const start = Date.parse(e.start);
      return [start, e.end ? Date.parse(e.end) : start + 3_600_000];
    };
    const [s, f] = span(event);
    return (await this.eventItems.list()).filter((other) => {
      if (other.id === event.id || other.allDay || event.allDay) return false;
      const [os, of] = span(other);
      return os < f && s < of;
    });
  }

  /* ---------- Memoria ---------- */

  readonly memory = {
    list: async (): Promise<MemoryEntry[]> => (await this.memoryItems.list()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    /** Guardar dos veces lo mismo no lo duplica; si ahora viene confirmado, queda confirmado. */
    add: async (text: string, source: MemoryEntry["source"], status: MemoryStatus = "confirmed"): Promise<MemoryEntry> => {
      const value = clean(text, "El recuerdo", 500);
      const existing = (await this.memoryItems.list()).find((m) => normalize(m.text) === normalize(value));
      if (existing) {
        return this.memoryItems.update(existing.id, (m) => ({
          ...m,
          status: m.status === "confirmed" || status === "confirmed" ? ("confirmed" as const) : ("inferred" as const),
          updatedAt: this.stamp(),
        }));
      }
      const at = this.stamp();
      return this.memoryItems.insert({ id: JsonCollection.newId("mem"), text: value, source, status, createdAt: at, updatedAt: at });
    },
    /** Editarlo a mano lo confirma: la persona dijo cómo es. */
    update: (id: string, text: string) =>
      this.memoryItems.update(id, (m) => ({
        ...m,
        text: clean(text, "El recuerdo", 500),
        source: "user" as const,
        status: "confirmed" as const,
        updatedAt: this.stamp(),
      })),
    confirm: (id: string) => this.memoryItems.update(id, (m) => ({ ...m, status: "confirmed" as const, updatedAt: this.stamp() })),
    remove: (id: string) => this.memoryItems.remove(id),
  };

  /* ---------- Bloques de memoria central ---------- */

  readonly memoryBlocks = {
    /** Los tres bloques en orden fijo; uno sin escribir vuelve vacío. */
    list: async (): Promise<MemoryBlock[]> => {
      const stored = new Map((await this.blockItems.list()).map((b) => [b.id, b]));
      return MEMORY_BLOCKS.map((id) => stored.get(id) ?? { id, text: "", updatedBy: "user" as const, updatedAt: new Date(0).toISOString() });
    },
    set: async (id: MemoryBlockId, text: string, by: MemoryBlock["updatedBy"]): Promise<MemoryBlock> => {
      const value = text.trim();
      if (value.length > MEMORY_BLOCK_MAX_CHARS) {
        throw new PlannerInputError(`El bloque ${id} supera ${MEMORY_BLOCK_MAX_CHARS} caracteres: resumilo antes de guardarlo.`);
      }
      const block: MemoryBlock = { id, text: value, updatedBy: by, updatedAt: this.stamp() };
      await this.blockItems.upsert(block);
      return block;
    },
    /** Suma una línea al final del bloque, sin tocar lo que ya tiene. */
    append: async (id: MemoryBlockId, line: string, by: MemoryBlock["updatedBy"]): Promise<MemoryBlock> => {
      const value = clean(line, "La línea", 500);
      const current = (await this.memoryBlocks.list()).find((b) => b.id === id)?.text ?? "";
      return this.memoryBlocks.set(id, current ? `${current}\n${value}` : value, by);
    },
  };

  /* ---------- Registro diario ---------- */

  readonly journal = {
    add: async (text: string, source: JournalEntry["source"]): Promise<JournalEntry> =>
      this.journalItems.insert({
        id: JsonCollection.newId("dia"),
        day: this.localDay(this.now()),
        text: clean(text, "La entrada del registro", 500),
        source,
        createdAt: this.stamp(),
      }),
    /** Entradas de un rango de días locales (AAAA-MM-DD, ambos incluidos), en orden. */
    list: async (range: { from?: string | undefined; to?: string | undefined } = {}): Promise<JournalEntry[]> =>
      (await this.journalItems.list())
        .filter((e) => (!range.from || e.day >= range.from) && (!range.to || e.day <= range.to))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    /** Hoy y los días anteriores (por defecto, hoy y ayer). */
    recent: async (days = 2): Promise<JournalEntry[]> => {
      const today = this.now();
      return this.journal.list({ from: this.localDay(addLocalDays(today, -(days - 1), this.timeZone)), to: this.localDay(today) });
    },
    remove: (id: string) => this.journalItems.remove(id),
  };

  /** AAAA-MM-DD del día local de la persona. */
  localDay(instant: Date): string {
    const w = wallClock(instant, this.timeZone);
    return `${w.year}-${String(w.month).padStart(2, "0")}-${String(w.day).padStart(2, "0")}`;
  }

  /* ---------- Avisos ---------- */

  readonly notifications = {
    /** Avisos ya visibles: los que esperan el fin de las horas de silencio no aparecen todavía. */
    list: async (filter: { unseen?: boolean | undefined; limit?: number | undefined } = {}): Promise<PlannerNotification[]> => {
      const now = this.stamp();
      return (await this.notificationItems.list())
        .filter((n) => (!filter.unseen || !n.seenAt) && (!n.notBefore || n.notBefore <= now))
        .sort((a, b) => visibleAt(b).localeCompare(visibleAt(a)))
        .slice(0, filter.limit ?? 50);
    },
    /**
     * Deja un aviso del sistema o de una rutina. `key` identifica el hecho (por
     * ejemplo, qué red y qué día): con la misma clave no se repite, así un
     * chequeo periódico avisa una vez. `notBefore` lo guarda hasta esa hora.
     */
    notify: async (
      title: string,
      key: string,
      options: { kind?: Exclude<NotificationKind, "reminder"> | undefined; notBefore?: string | undefined } = {},
    ): Promise<PlannerNotification | null> => {
      const kind = options.kind ?? "system";
      return this.notificationItems.insertUnless((n) => n.kind === kind && n.refId === key, {
        id: JsonCollection.newId("ntf"),
        kind,
        title: title.length > 500 ? `${title.slice(0, 499)}…` : title,
        refId: key,
        createdAt: this.stamp(),
        ...(options.notBefore ? { notBefore: options.notBefore } : {}),
        delivered: [],
      });
    },
    markSeen: async (id?: string): Promise<number> =>
      (
        await this.notificationItems.updateWhere(
          (n) => !n.seenAt && (id === undefined || n.id === id),
          (n) => ({ ...n, seenAt: this.stamp() }),
        )
      ).length,
    /**
     * Un equipo dijo recordatorios por su cuenta mientras estaba sin conexión:
     * los avisos de esas veces quedan entregados en ese canal y no se repiten al
     * volver. Cuenta solo avisos creados desde un minuto antes de cada hora hasta un día después.
     */
    markDelivered: async (
      channel: NotificationChannel,
      fired: ReadonlyArray<{ reminderId: string; at: string }>,
    ): Promise<number> => {
      const windows = fired
        .map((f) => ({ reminderId: f.reminderId, at: Date.parse(f.at) }))
        .filter((f) => f.reminderId && Number.isFinite(f.at));
      if (windows.length === 0) return 0;
      const matches = (n: PlannerNotification): boolean => {
        const created = Date.parse(n.createdAt);
        return windows.some((w) => w.reminderId === n.refId && created >= w.at - 60_000 && created <= w.at + 86_400_000);
      };
      return (
        await this.notificationItems.updateWhere(
          (n) => n.kind === "reminder" && !n.delivered.includes(channel) && matches(n),
          (n) => ({ ...n, delivered: [...n.delivered, channel] }),
        )
      ).length;
    },
    /**
     * Toma los avisos recientes que este canal todavía no entregó y los marca como
     * entregados en la misma escritura: dos procesos no dicen el mismo aviso dos veces.
     */
    claim: async (channel: NotificationChannel, maxAgeMs = 10 * 60_000): Promise<PlannerNotification[]> => {
      const now = this.stamp();
      const since = new Date(this.now().getTime() - maxAgeMs).toISOString();
      return this.notificationItems.updateWhere(
        (n) => !n.seenAt && visibleAt(n) >= since && visibleAt(n) <= now && !n.delivered.includes(channel),
        (n) => ({ ...n, delivered: [...n.delivered, channel] }),
      );
    },
  };

  /** Lo que hay que mirar hoy: para el prompt y para la vista del dashboard. */
  async today(): Promise<{ tasks: Task[]; events: CalendarEvent[]; reminders: Reminder[] }> {
    const now = this.now();
    const end = addLocalDays(now, 1, this.timeZone).toISOString();
    const [tasks, events, reminders] = await Promise.all([
      this.tasks.list({ status: "open", dueBefore: end }),
      this.events.list({ from: now.toISOString(), to: end }),
      this.reminders.list({ status: "scheduled" }),
    ]);
    return { tasks, events, reminders: reminders.filter((r) => r.at < end) };
  }
}

/** Desde cuándo se puede mostrar un aviso: al crearse o al terminar las horas de silencio. */
function visibleAt(n: PlannerNotification): string {
  return n.notBefore ?? n.createdAt;
}

function cleanTags(tags: string[] | undefined): string[] {
  const seen = new Set<string>();
  for (const tag of tags ?? []) {
    const value = tag.trim().toLowerCase().slice(0, 40);
    if (value) seen.add(value);
  }
  return [...seen].slice(0, 10);
}

/** Próxima vez de un recordatorio que se repite, a la misma hora local. */
export function nextOccurrence(from: Date, repeat: Exclude<ReminderRepeat, "none">, timeZone: string): Date {
  if (repeat === "daily") return addLocalDays(from, 1, timeZone);
  if (repeat === "weekly") return addLocalDays(from, 7, timeZone);
  let next = addLocalDays(from, 1, timeZone);
  while ([0, 6].includes(localWeekday(next, timeZone))) next = addLocalDays(next, 1, timeZone);
  return next;
}

export function createPlanner(options: PlannerOptions = {}): Planner {
  return new Planner(options);
}

export const isPlannerNotFound = (error: unknown): error is PlannerNotFoundError => error instanceof PlannerNotFoundError;
