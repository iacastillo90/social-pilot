import { z } from "zod";

import { MEMORY_BLOCK_MAX_CHARS, MEMORY_BLOCKS, MEMORY_KINDS, MemoryIndex, REMINDER_REPEATS, TOOL_DECISIONS, type Planner } from "@social-pilot/core";

/**
 * Rutas del organizador para el dashboard: `/api/planner/<colección>[/<id>]`,
 * `/api/notifications` y `/api/assistant/policy`. Son datos de la propia persona,
 * así que se editan directo (no pasan por la cola de aprobación).
 */
export type PlannerRouteResult = { status: number; body: unknown };

const text = (max: number) => z.string().trim().min(1).max(max);
const optional = (max: number) => z.string().max(max).optional();
const nullable = (max: number) => z.string().max(max).nullable().optional();
const priority = z.enum(["low", "normal", "high"]);

const schemas = {
  tasks: {
    create: z.object({ title: text(200), notes: optional(4000), due: optional(64), priority: priority.optional() }).strict(),
    update: z
      .object({
        title: text(200).optional(),
        notes: nullable(4000),
        due: nullable(64),
        priority: priority.optional(),
        status: z.enum(["open", "done"]).optional(),
      })
      .strict(),
  },
  notes: {
    create: z.object({ title: text(200), body: optional(20000), tags: z.array(text(40)).max(10).optional() }).strict(),
    update: z.object({ title: text(200).optional(), body: optional(20000), tags: z.array(text(40)).max(10).optional() }).strict(),
  },
  reminders: {
    create: z.object({ text: text(500), at: text(64), repeat: z.enum(REMINDER_REPEATS).optional() }).strict(),
    update: z
      .object({ text: text(500).optional(), at: text(64).optional(), repeat: z.enum(REMINDER_REPEATS).optional(), status: z.literal("cancelled").optional() })
      .strict(),
  },
  events: {
    create: z
      .object({ title: text(200), start: text(64), end: optional(64), allDay: z.boolean().optional(), location: optional(300), notes: optional(4000) })
      .strict(),
    update: z
      .object({
        title: text(200).optional(),
        start: text(64).optional(),
        end: nullable(64),
        allDay: z.boolean().optional(),
        location: nullable(300),
        notes: nullable(4000),
      })
      .strict(),
  },
  memory: {
    create: z.object({ text: text(500) }).strict(),
    // Editar el texto lo confirma; `status: "confirmed"` solo confirma un recuerdo inferido.
    update: z
      .object({ text: text(500).optional(), status: z.literal("confirmed").optional() })
      .strict()
      .refine((body) => body.text !== undefined || body.status !== undefined, "Mandá el texto nuevo o status: confirmed."),
  },
  block: z.object({ text: z.string().max(MEMORY_BLOCK_MAX_CHARS) }).strict(),
  journal: z.object({ text: text(500) }).strict(),
};

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Usá AAAA-MM-DD.");
const searchQuery = z.object({
  q: z.string().trim().min(1).max(300),
  limit: z.coerce.number().int().min(1).max(30).optional(),
  kinds: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(",") : undefined))
    .pipe(z.array(z.enum(MEMORY_KINDS)).optional()),
});

/** Un índice por carpeta: abrirlo cuesta, y se reusa entre pedidos. */
const indexes = new Map<string, MemoryIndex>();
function memoryIndexFor(planner: Planner): MemoryIndex {
  let index = indexes.get(planner.storageDir);
  if (!index) {
    index = new MemoryIndex({ storageDir: planner.storageDir });
    indexes.set(planner.storageDir, index);
  }
  return index;
}

const policySchema = z.object({ decisions: z.record(z.string(), z.enum(TOOL_DECISIONS)) }).strict();

export async function plannerRoute(
  planner: Planner,
  method: string,
  parts: string[],
  query: URLSearchParams,
  readBody: () => Promise<unknown>,
): Promise<PlannerRouteResult | undefined> {
  // parts = ["api", "planner", coleccion, id?]
  if (parts[1] === "notifications") {
    if (method === "GET" && parts.length === 2) {
      const unseen = query.get("unseen") === "1" || query.get("unseen") === "true";
      return { status: 200, body: { notifications: await planner.notifications.list({ unseen, limit: 50 }) } };
    }
    if (method === "POST" && parts.length === 3 && parts[2] === "seen") {
      const body = z.object({ id: z.string().max(80).optional() }).strict().parse((await readBody()) ?? {});
      return { status: 200, body: { updated: await planner.notifications.markSeen(body.id) } };
    }
    return undefined;
  }

  if (parts[1] === "assistant" && parts[2] === "policy" && parts.length === 3) {
    if (method === "GET") return { status: 200, body: { decisions: await planner.toolDecisions.get() } };
    if (method === "PUT") {
      const body = policySchema.parse(await readBody());
      return { status: 200, body: { decisions: await planner.toolDecisions.set(body.decisions) } };
    }
    return undefined;
  }

  if (parts[1] !== "planner") return undefined;
  const collection = parts[2];
  const id = parts[3];
  if (parts.length > 4) return undefined;

  if (collection === "today" && method === "GET" && !id) return { status: 200, body: await planner.today() };

  switch (collection) {
    case "tasks": {
      if (method === "GET" && !id) {
        const status = z.enum(["open", "done", "all"]).optional().parse(query.get("status") ?? undefined);
        return { status: 200, body: { tasks: await planner.tasks.list({ status: status ?? "all" }) } };
      }
      if (method === "POST" && !id) return { status: 201, body: await planner.tasks.create(schemas.tasks.create.parse(await readBody())) };
      if (method === "PATCH" && id) return { status: 200, body: await planner.tasks.update(id, schemas.tasks.update.parse(await readBody())) };
      if (method === "DELETE" && id) return { status: 200, body: { ok: true, removed: await planner.tasks.remove(id) } };
      return undefined;
    }
    case "notes": {
      if (method === "GET" && !id) {
        const q = query.get("q")?.trim();
        return { status: 200, body: { notes: q ? await planner.notes.search(q, 50) : await planner.notes.list() } };
      }
      if (method === "POST" && !id) return { status: 201, body: await planner.notes.create(schemas.notes.create.parse(await readBody())) };
      if (method === "PATCH" && id) return { status: 200, body: await planner.notes.update(id, schemas.notes.update.parse(await readBody())) };
      if (method === "DELETE" && id) return { status: 200, body: { ok: true, removed: await planner.notes.remove(id) } };
      return undefined;
    }
    case "reminders": {
      if (method === "GET" && !id) {
        const status = z.enum(["scheduled", "done", "cancelled", "all"]).optional().parse(query.get("status") ?? undefined);
        return { status: 200, body: { reminders: await planner.reminders.list({ status: status ?? "all" }) } };
      }
      if (method === "POST" && !id) return { status: 201, body: await planner.reminders.create(schemas.reminders.create.parse(await readBody())) };
      if (method === "PATCH" && id) {
        const { status, ...patch } = schemas.reminders.update.parse(await readBody());
        const updated = Object.keys(patch).length ? await planner.reminders.update(id, patch) : await planner.reminders.get(id);
        return { status: 200, body: status === "cancelled" ? await planner.reminders.cancel(id) : updated };
      }
      if (method === "DELETE" && id) return { status: 200, body: { ok: true, removed: await planner.reminders.remove(id) } };
      return undefined;
    }
    case "events": {
      if (method === "GET" && !id) {
        return {
          status: 200,
          body: { events: await planner.events.list({ from: query.get("from") ?? undefined, to: query.get("to") ?? undefined }) },
        };
      }
      if (method === "POST" && !id) return { status: 201, body: await planner.events.create(schemas.events.create.parse(await readBody())) };
      if (method === "PATCH" && id) return { status: 200, body: await planner.events.update(id, schemas.events.update.parse(await readBody())) };
      if (method === "DELETE" && id) return { status: 200, body: { ok: true, removed: await planner.events.remove(id) } };
      return undefined;
    }
    case "memory": {
      if (method === "GET" && !id) return { status: 200, body: { memory: await planner.memory.list() } };
      if (method === "POST" && !id) return { status: 201, body: await planner.memory.add(schemas.memory.create.parse(await readBody()).text, "user") };
      if (method === "PATCH" && id) {
        const body = schemas.memory.update.parse(await readBody());
        return { status: 200, body: body.text !== undefined ? await planner.memory.update(id, body.text) : await planner.memory.confirm(id) };
      }
      if (method === "DELETE" && id) return { status: 200, body: { ok: true, removed: await planner.memory.remove(id) } };
      return undefined;
    }
    case "memory-blocks": {
      if (method === "GET" && !id) return { status: 200, body: { blocks: await planner.memoryBlocks.list() } };
      if (method === "PUT" && id) {
        const block = z.enum(MEMORY_BLOCKS).safeParse(id);
        if (!block.success) return undefined;
        return { status: 200, body: await planner.memoryBlocks.set(block.data, schemas.block.parse(await readBody()).text, "user") };
      }
      return undefined;
    }
    case "journal": {
      if (method === "GET" && !id) {
        const from = query.get("from");
        const to = query.get("to");
        const entries =
          from || to ? await planner.journal.list({ from: from ? day.parse(from) : undefined, to: to ? day.parse(to) : undefined }) : await planner.journal.recent(7);
        return { status: 200, body: { journal: entries } };
      }
      if (method === "POST" && !id) return { status: 201, body: await planner.journal.add(schemas.journal.parse(await readBody()).text, "user") };
      if (method === "DELETE" && id) return { status: 200, body: { ok: true, removed: await planner.journal.remove(id) } };
      return undefined;
    }
    case "search": {
      if (method !== "GET" || id) return undefined;
      const params = searchQuery.parse({ q: query.get("q") ?? "", limit: query.get("limit") ?? undefined, kinds: query.get("kinds") ?? undefined });
      return { status: 200, body: { results: await memoryIndexFor(planner).search(params.q, { limit: params.limit, kinds: params.kinds }) } };
    }
    default:
      return undefined;
  }
}
