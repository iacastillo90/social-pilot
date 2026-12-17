import { z } from "zod";

import {
  fetchPage,
  htmlToText,
  MEMORY_BLOCK_MAX_CHARS,
  MEMORY_BLOCKS,
  MEMORY_KINDS,
  REMINDER_REPEATS,
  searchWeb,
  WebError,
  type MemoryIndex,
  type Planner,
  type WebSearchConfig,
} from "@social-pilot/core";

/**
 * Herramientas generales del asistente: organizador personal (tareas, notas,
 * recordatorios, agenda), memoria de largo plazo y lectura de la web.
 *
 * Todas trabajan sobre datos de la propia persona en su almacenamiento o leen la
 * web pública: no hablan en su nombre con nadie. Por eso no pasan por la cola de
 * aprobación; borrar algo sí pide un "sí" (destructiveHint) según la política.
 */

export type AssistantToolDeps = {
  planner: Planner;
  webSearch: WebSearchConfig;
  /** Búsqueda en recuerdos, notas, registro y conversaciones. */
  memoryIndex: MemoryIndex;
  /** Solo tests: reemplaza el fetch de búsqueda y de lectura. */
  fetchImpl?: typeof fetch | undefined;
};

type Annotations = { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };

export type AssistantTool = {
  description: string;
  input: z.ZodObject<z.ZodRawShape>;
  annotations: Annotations;
  run: (deps: AssistantToolDeps, args: never) => Promise<Record<string, unknown>>;
};

const id = (what: string) => z.string().min(1).max(80).describe(`Id de ${what} (lo devuelve la herramienta que lo lista o lo crea)`);
const when = (what: string) =>
  z
    .string()
    .min(10)
    .max(40)
    .describe(`${what}: ISO 8601. Sin zona (2026-12-17T09:00) se entiende en la hora local de la persona; una fecha sola es el día entero.`);
const priority = z.enum(["low", "normal", "high"]);

const READ: Annotations = { readOnlyHint: true, openWorldHint: false };
const WRITE: Annotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const DELETE: Annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
const WEB: Annotations = { readOnlyHint: true, openWorldHint: true };
/**
 * Lee datos de la propia persona, pero entre ellos van conversaciones donde el
 * asistente pudo repetir algo leído en la web: el resultado se trata como no
 * confiable, igual que una página.
 */
const SEARCH_OWN: Annotations = { readOnlyHint: true, openWorldHint: true };

function tool<S extends z.ZodRawShape>(
  description: string,
  shape: S,
  annotations: Annotations,
  run: (deps: AssistantToolDeps, args: z.infer<z.ZodObject<S>>) => Promise<Record<string, unknown>>,
): AssistantTool {
  return { description, input: z.object(shape).strict() as unknown as z.ZodObject<z.ZodRawShape>, annotations, run: run as AssistantTool["run"] };
}

/** "mié 17 dic, 09:00": el modelo lo lee y lo dice sin hacer cuentas de zona horaria. */
function local(iso: string | undefined, timeZone: string, dateOnly = false): string | undefined {
  if (!iso) return undefined;
  return new Intl.DateTimeFormat("es-AR", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(dateOnly ? {} : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" as const }),
  }).format(new Date(iso));
}

function withLocal<T extends Record<string, unknown>>(item: T, keys: string[], timeZone: string): T & { local: Record<string, string> } {
  const labels: Record<string, string> = {};
  for (const key of keys) {
    const value = item[key];
    if (typeof value === "string") labels[key] = local(value, timeZone, item.allDay === true) as string;
  }
  return { ...item, local: labels };
}

export const ASSISTANT_TOOLS = {
  /* ---------- Tareas ---------- */
  tasks_list: tool(
    "List the user's to-do tasks (open by default). Use dueBefore to see what is due soon.",
    {
      status: z.enum(["open", "done", "all"]).optional(),
      dueBefore: when("Only tasks due before this").optional(),
    },
    READ,
    async ({ planner }, args) => {
      const tasks = await planner.tasks.list({ status: args.status, dueBefore: args.dueBefore, limit: 50 });
      return { tasks: tasks.map((t) => withLocal(t, ["due"], planner.timeZone)) };
    },
  ),
  task_create: tool(
    "Add a task to the user's to-do list. This only writes to their own list.",
    {
      title: z.string().min(1).max(300),
      notes: z.string().max(4000).optional(),
      due: when("Due date").optional(),
      priority: priority.optional(),
    },
    WRITE,
    async ({ planner }, args) => ({ task: withLocal(await planner.tasks.create(args), ["due"], planner.timeZone) }),
  ),
  task_update: tool(
    "Edit a task, mark it done (status: done) or reopen it. Pass null to clear notes or due.",
    {
      taskId: id("la tarea"),
      title: z.string().min(1).max(300).optional(),
      notes: z.string().max(4000).nullable().optional(),
      due: when("New due date").nullable().optional(),
      priority: priority.optional(),
      status: z.enum(["open", "done"]).optional(),
    },
    WRITE,
    async ({ planner }, { taskId, ...patch }) => ({ task: withLocal(await planner.tasks.update(taskId, patch), ["due"], planner.timeZone) }),
  ),
  task_delete: tool("Delete a task for good (to finish it, use task_update with status done).", { taskId: id("la tarea") }, DELETE, async ({ planner }, args) => {
    const task = await planner.tasks.remove(args.taskId);
    return { deleted: { id: task.id, title: task.title } };
  }),

  /* ---------- Notas ---------- */
  notes_search: tool(
    "Search the user's notes by words (accents and case do not matter). Without query, lists the latest notes.",
    { query: z.string().max(200).optional(), limit: z.number().int().min(1).max(20).optional() },
    READ,
    async ({ planner }, args) => ({ notes: await planner.notes.search(args.query ?? "", args.limit ?? 10) }),
  ),
  note_create: tool(
    "Save a note for the user (ideas, information to keep, summaries).",
    { title: z.string().min(1).max(200), body: z.string().max(20000).optional(), tags: z.array(z.string().min(1).max(40)).max(10).optional() },
    WRITE,
    async ({ planner }, args) => ({ note: await planner.notes.create(args) }),
  ),
  note_update: tool(
    "Edit a note. To add text, send the whole new body.",
    {
      noteId: id("la nota"),
      title: z.string().min(1).max(200).optional(),
      body: z.string().max(20000).optional(),
      tags: z.array(z.string().min(1).max(40)).max(10).optional(),
    },
    WRITE,
    async ({ planner }, { noteId, ...patch }) => ({ note: await planner.notes.update(noteId, patch) }),
  ),
  note_delete: tool("Delete a note for good.", { noteId: id("la nota") }, DELETE, async ({ planner }, args) => {
    const note = await planner.notes.remove(args.noteId);
    return { deleted: { id: note.id, title: note.title } };
  }),

  /* ---------- Recordatorios ---------- */
  reminders_list: tool(
    "List the user's reminders (scheduled by default).",
    { status: z.enum(["scheduled", "done", "cancelled", "all"]).optional() },
    READ,
    async ({ planner }, args) => ({
      reminders: (await planner.reminders.list({ status: args.status })).map((r) => withLocal(r, ["at"], planner.timeZone)),
    }),
  ),
  reminder_create: tool(
    "Schedule a reminder. When it is due, the dashboard shows it and the voice device says it out loud. repeat: none, daily, weekdays or weekly.",
    { text: z.string().min(1).max(500), at: when("When"), repeat: z.enum(REMINDER_REPEATS).optional() },
    WRITE,
    async ({ planner }, args) => ({ reminder: withLocal(await planner.reminders.create(args), ["at"], planner.timeZone) }),
  ),
  reminder_update: tool(
    "Change the text, time or repetition of a reminder.",
    { reminderId: id("el recordatorio"), text: z.string().min(1).max(500).optional(), at: when("New time").optional(), repeat: z.enum(REMINDER_REPEATS).optional() },
    WRITE,
    async ({ planner }, { reminderId, ...patch }) => ({ reminder: withLocal(await planner.reminders.update(reminderId, patch), ["at"], planner.timeZone) }),
  ),
  reminder_cancel: tool("Cancel a reminder so it does not ring.", { reminderId: id("el recordatorio") }, WRITE, async ({ planner }, args) => ({
    reminder: withLocal(await planner.reminders.cancel(args.reminderId), ["at"], planner.timeZone),
  })),

  /* ---------- Agenda ---------- */
  agenda_list: tool(
    "List the user's calendar events in a range (default: from now to 7 days ahead).",
    { from: when("From").optional(), to: when("To").optional() },
    READ,
    async ({ planner }, args) => {
      const from = args.from ?? new Date().toISOString();
      const to = args.to ?? new Date(Date.now() + 7 * 86_400_000).toISOString();
      const events = await planner.events.list({ from, to });
      return { events: events.map((e) => withLocal(e, ["start", "end"], planner.timeZone)) };
    },
  ),
  event_create: tool(
    "Add an event to the user's own calendar. The answer lists other events that overlap: tell the user.",
    {
      title: z.string().min(1).max(300),
      start: when("Start"),
      end: when("End").optional(),
      allDay: z.boolean().optional(),
      location: z.string().max(300).optional(),
      notes: z.string().max(4000).optional(),
    },
    WRITE,
    async ({ planner }, args) => {
      const { conflicts, ...event } = await planner.events.create(args);
      return {
        event: withLocal(event, ["start", "end"], planner.timeZone),
        conflicts: conflicts.map((c) => withLocal({ id: c.id, title: c.title, start: c.start, end: c.end }, ["start", "end"], planner.timeZone)),
      };
    },
  ),
  event_update: tool(
    "Move or edit a calendar event. Pass null to clear end, location or notes.",
    {
      eventId: id("el evento"),
      title: z.string().min(1).max(300).optional(),
      start: when("New start").optional(),
      end: when("New end").nullable().optional(),
      allDay: z.boolean().optional(),
      location: z.string().max(300).nullable().optional(),
      notes: z.string().max(4000).nullable().optional(),
    },
    WRITE,
    async ({ planner }, { eventId, ...patch }) => ({ event: withLocal(await planner.events.update(eventId, patch), ["start", "end"], planner.timeZone) }),
  ),
  event_delete: tool("Delete a calendar event for good.", { eventId: id("el evento") }, DELETE, async ({ planner }, args) => {
    const event = await planner.events.remove(args.eventId);
    return { deleted: { id: event.id, title: event.title } };
  }),

  /* ---------- Memoria ---------- */
  memory_list: tool(
    "List what you remember long-term about the user. status 'inferred' means you deduced it and the user has not confirmed it yet.",
    {},
    READ,
    async ({ planner }) => ({
      memories: (await planner.memory.list()).map((m) => ({ id: m.id, text: m.text, status: m.status })),
    }),
  ),
  memory_save: tool(
    "Remember a lasting fact or preference (one short sentence, e.g. 'Prefiere reuniones por la mañana'). Use inferred: true when you deduced it instead of the user saying it, and tell the user you noted it so they can correct it. Never save passwords, codes, card numbers or health details.",
    { text: z.string().min(1).max(500), inferred: z.boolean().optional().describe("true si lo dedujiste y la persona no lo dijo") },
    WRITE,
    async ({ planner }, args) => {
      if (looksSecret(args.text)) throw new Error("No guardo contraseñas, códigos ni números de tarjeta en la memoria.");
      const memory = await planner.memory.add(args.text, "assistant", args.inferred ? "inferred" : "confirmed");
      return { memory: { id: memory.id, text: memory.text, status: memory.status } };
    },
  ),
  memory_confirm: tool(
    "Mark an inferred memory as confirmed, only after the user said in this conversation that it is right.",
    { memoryId: id("el recuerdo") },
    WRITE,
    async ({ planner }, args) => {
      const memory = await planner.memory.confirm(args.memoryId);
      return { memory: { id: memory.id, text: memory.text, status: memory.status } };
    },
  ),
  memory_search: tool(
    "Search everything you know about the user: memories, notes, the daily journal and past chat, Telegram and voice conversations. Use it before saying you don't remember something. Cite what you use with its date and channel (e.g. 'el 10 de diciembre, por voz').",
    {
      query: z.string().min(1).max(300).describe("Palabras clave, no una pregunta entera"),
      kinds: z.array(z.enum(MEMORY_KINDS)).max(4).optional().describe("fact, journal, note o conversation; sin esto busca en todo"),
      limit: z.number().int().min(1).max(20).optional(),
    },
    SEARCH_OWN,
    async ({ memoryIndex }, args) => ({ results: await memoryIndex.search(args.query, { kinds: args.kinds, limit: args.limit }) }),
  ),
  memory_block_append: tool(
    `Add one line to a core memory block that is always in your context: persona (who the user is), preferencias (how they like things) or contexto (what they are working on now). Up to ${MEMORY_BLOCK_MAX_CHARS} characters per block. Same rules as memory_save: nothing secret.`,
    { block: z.enum(MEMORY_BLOCKS), line: z.string().min(1).max(500) },
    WRITE,
    async ({ planner }, args) => {
      if (looksSecret(args.line)) throw new Error("No guardo contraseñas, códigos ni números de tarjeta en la memoria.");
      const block = await planner.memoryBlocks.append(args.block, args.line, "assistant");
      return { block: { id: block.id, text: block.text, chars: block.text.length } };
    },
  ),
  memory_block_replace: tool(
    "Rewrite a whole core memory block (to summarize it when it is full, or to fix something wrong). It replaces what was there, so it asks the user first.",
    { block: z.enum(MEMORY_BLOCKS), text: z.string().max(MEMORY_BLOCK_MAX_CHARS) },
    { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async ({ planner }, args) => {
      if (looksSecret(args.text)) throw new Error("No guardo contraseñas, códigos ni números de tarjeta en la memoria.");
      const block = await planner.memoryBlocks.set(args.block, args.text, "assistant");
      return { block: { id: block.id, text: block.text, chars: block.text.length } };
    },
  ),
  journal_add: tool(
    "Write one line in today's journal: something decided, done or agreed with the user (e.g. 'Se movió la reunión con Ana al jueves'). Not for chit-chat.",
    { text: z.string().min(1).max(500) },
    WRITE,
    async ({ planner }, args) => {
      if (looksSecret(args.text)) throw new Error("No guardo contraseñas, códigos ni números de tarjeta en el registro.");
      const entry = await planner.journal.add(args.text, "assistant");
      return { entry: { id: entry.id, day: entry.day, text: entry.text } };
    },
  ),
  journal_list: tool(
    "Read the daily journal between two local days (YYYY-MM-DD, both included). Without dates it returns today and yesterday.",
    {
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    },
    READ,
    async ({ planner }, args) => {
      const entries = args.from || args.to ? await planner.journal.list({ from: args.from, to: args.to }) : await planner.journal.recent();
      return { entries: entries.slice(-100).map((e) => ({ id: e.id, day: e.day, text: e.text })) };
    },
  ),
  memory_forget: tool("Forget something you remembered about the user.", { memoryId: id("el recuerdo") }, DELETE, async ({ planner }, args) => {
    const memory = await planner.memory.remove(args.memoryId);
    return { forgotten: { id: memory.id, text: memory.text } };
  }),

  /* ---------- Web ---------- */
  web_search: tool(
    "Search the public web. Returns titles, URLs and snippets; use web_read to read a result before answering with details. Cite the source.",
    { query: z.string().min(1).max(300), limit: z.number().int().min(1).max(10).optional() },
    WEB,
    async ({ webSearch, fetchImpl }, args) => ({ results: await searchWeb(args.query, webSearch, { limit: args.limit, fetchImpl }) }),
  ),
  web_read: tool(
    "Read a public web page and get its readable text (to answer, summarize or compare). Only http(s) on public hosts.",
    { url: z.string().url().max(2000), maxChars: z.number().int().min(500).max(20000).optional() },
    WEB,
    async ({ fetchImpl }, args) => {
      const page = await fetchPage(args.url, { fetchImpl });
      const type = page.contentType.toLowerCase();
      if (type && !/text\/|html|xml|json/.test(type)) throw new WebError(`No puedo leer ese tipo de archivo (${type.split(";")[0]}).`);
      const readable = /html|xml/.test(type) || /<html|<body|<p[\s>]/i.test(page.body) ? htmlToText(page.body, args.maxChars) : plain(page.body, args.maxChars ?? 12_000);
      return { url: page.url, title: readable.title, text: readable.text, truncated: readable.truncated || page.truncated };
    },
  ),
} satisfies Record<string, AssistantTool>;

export type AssistantToolName = keyof typeof ASSISTANT_TOOLS;

function plain(text: string, maxChars: number): { title: string; text: string; truncated: boolean } {
  const clean = text.replace(/\r/g, "").trim();
  return { title: "", text: clean.length > maxChars ? `${clean.slice(0, maxChars)}…` : clean, truncated: clean.length > maxChars };
}

/** Lo que parece un secreto no va a la memoria (aunque el modelo lo intente). */
export function looksSecret(text: string): boolean {
  return /(contrase(ñ|n)a|password|clave|pin\b|token|cvv|c[oó]digo de (verificaci[oó]n|seguridad))/i.test(text) || /\b(?:\d[ -]?){13,19}\b/.test(text);
}
