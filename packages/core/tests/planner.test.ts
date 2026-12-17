import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { addLocalDays, createPlanner, nextOccurrence, parseDateTime, PlannerInputError, PlannerNotFoundError, wallClock } from "../src/index.js";

const TZ = "America/Santiago";

describe("planner time helpers", () => {
  it("reads local times in the person's zone and keeps explicit offsets", () => {
    expect(parseDateTime("2026-12-17T09:00", TZ)?.toISOString()).toBe("2026-12-17T12:00:00.000Z");
    expect(parseDateTime("2026-12-17", TZ)?.toISOString()).toBe("2026-12-17T03:00:00.000Z");
    expect(parseDateTime("2026-12-17T09:00:00Z", TZ)?.toISOString()).toBe("2026-12-17T09:00:00.000Z");
    expect(parseDateTime("2026-07-01T09:00:00-04:00", TZ)?.toISOString()).toBe("2026-07-01T13:00:00.000Z");
    expect(parseDateTime("mañana a las 9", TZ)).toBeUndefined();
    expect(parseDateTime("2026-13-01", TZ)).toBeUndefined();
  });

  it("keeps the local hour across daylight saving changes", () => {
    // Chile pasa a horario de invierno (UTC-4) el primer domingo de abril de 2026.
    const before = parseDateTime("2026-04-04T09:00", TZ) as Date;
    const after = addLocalDays(before, 1, TZ);
    expect(wallClock(after, TZ)).toMatchObject({ day: 5, hour: 9, minute: 0 });
    expect(after.getTime() - before.getTime()).toBe(25 * 3_600_000);
  });

  it("skips weekends for weekday reminders", () => {
    const friday = parseDateTime("2026-12-18T08:30", TZ) as Date;
    expect(wallClock(nextOccurrence(friday, "weekdays", TZ), TZ)).toMatchObject({ day: 21, hour: 8, minute: 30 });
    expect(wallClock(nextOccurrence(friday, "weekly", TZ), TZ)).toMatchObject({ day: 25 });
  });
});

describe("planner", () => {
  let dir: string;
  let now: Date;
  const planner = () => createPlanner({ storageDir: dir, timeZone: TZ, now: () => now });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "planner-"));
    now = new Date("2026-12-16T13:00:00Z"); // 10:00 en Santiago
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("creates, completes and lists tasks by due date", async () => {
    const p = planner();
    const late = await p.tasks.create({ title: "Pagar la luz", due: "2026-12-20" });
    const soon = await p.tasks.create({ title: "Llamar al dentista", due: "2026-12-17T11:00", priority: "high" });
    await p.tasks.create({ title: "Leer el libro" });
    expect((await p.tasks.list()).map((t) => t.title)).toEqual(["Llamar al dentista", "Pagar la luz", "Leer el libro"]);
    expect((await p.tasks.list({ dueBefore: "2026-12-18" })).map((t) => t.id)).toEqual([soon.id]);

    const done = await p.tasks.update(late.id, { status: "done" });
    expect(done.completedAt).toBe(now.toISOString());
    expect((await p.tasks.list()).map((t) => t.id)).not.toContain(late.id);
    expect((await p.tasks.list({ status: "done" })).map((t) => t.id)).toEqual([late.id]);
    const reopened = await p.tasks.update(late.id, { status: "open", due: null });
    expect(reopened.completedAt).toBeUndefined();
    expect(reopened.due).toBeUndefined();

    await expect(p.tasks.create({ title: "   " })).rejects.toBeInstanceOf(PlannerInputError);
    await expect(p.tasks.update("task_nope", { title: "x" })).rejects.toBeInstanceOf(PlannerNotFoundError);
  });

  it("lists the upcoming reminder times for a device, with repeats expanded", async () => {
    const p = planner();
    const once = await p.reminders.create({ text: "Sacar la basura", at: "2026-12-16T18:00" });
    const daily = await p.reminders.create({ text: "Tomar agua", at: "2026-12-16T10:15", repeat: "daily" });
    await p.reminders.create({ text: "Lejos", at: "2026-12-30T10:00" });
    const cancelled = await p.reminders.create({ text: "No va", at: "2026-12-16T19:00" });
    await p.reminders.cancel(cancelled.id);

    now = new Date("2026-12-16T13:30:00Z"); // 10:30: el diario de hoy ya pasó
    const items = await p.reminders.upcoming({ withinMs: 48 * 3_600_000 });
    expect(items.map((i) => [i.text, wallClock(new Date(i.at), TZ).day])).toEqual([
      ["Sacar la basura", 16],
      ["Tomar agua", 17],
      ["Tomar agua", 18],
    ]);
    expect(items[0]?.id).toBe(`${once.id}@${items[0]?.at}`);
    expect(items[1]?.reminderId).toBe(daily.id);
    expect(await p.reminders.upcoming({ max: 1 })).toHaveLength(1);
  });

  it("marks reminder notices a device already said offline as delivered on that channel", async () => {
    const p = planner();
    const r = await p.reminders.create({ text: "Tomar agua", at: "2026-12-16T10:15", repeat: "daily" });
    now = new Date("2026-12-16T13:15:30Z");
    await p.reminders.fireDue();
    expect(await p.notifications.markDelivered("voice", [{ reminderId: "otro", at: "2026-12-16T13:15:00.000Z" }])).toBe(0);
    expect(await p.notifications.markDelivered("voice", [{ reminderId: r.id, at: "2026-12-16T13:15:00.000Z" }])).toBe(1);
    expect(await p.notifications.claim("voice")).toEqual([]);
    // El dashboard lo sigue mostrando.
    expect((await p.notifications.claim("dashboard")).length).toBe(1);
    // Una vez vieja (de otro día) no cuenta.
    expect(await p.notifications.markDelivered("dashboard", [{ reminderId: r.id, at: "2026-12-10T13:15:00.000Z" }])).toBe(0);
  });

  it("searches notes without accents or case, title first", async () => {
    const p = planner();
    await p.notes.create({ title: "Ideas de posts", body: "Hablar de la migración a TypeScript" });
    await p.notes.create({ title: "Migración del servidor", body: "pasos", tags: ["Trabajo"] });
    const hits = await p.notes.search("migracion");
    expect(hits.map((n) => n.title)).toEqual(["Migración del servidor", "Ideas de posts"]);
    expect((await p.notes.search("trabajo pasos")).map((n) => n.title)).toEqual(["Migración del servidor"]);
    expect(await p.notes.search("inexistente")).toEqual([]);
  });

  it("fires due reminders once, repeats at the same local hour and claims notifications per channel", async () => {
    const p = planner();
    const once = await p.reminders.create({ text: "Sacar la basura", at: "2026-12-16T10:30" });
    const daily = await p.reminders.create({ text: "Tomar agua", at: "2026-12-16T10:15", repeat: "daily" });
    await expect(p.reminders.create({ text: "tarde", at: "2026-12-16T09:00" })).rejects.toThrow(/ya pasó/);

    expect(await p.reminders.fireDue()).toEqual([]);
    now = new Date("2026-12-16T13:40:00Z");
    const fired = await p.reminders.fireDue();
    expect(fired.map((n) => n.title).sort()).toEqual(["Sacar la basura", "Tomar agua"]);
    expect(await p.reminders.fireDue()).toEqual([]);

    expect((await p.reminders.get(once.id)).status).toBe("done");
    const next = await p.reminders.get(daily.id);
    expect(next.status).toBe("scheduled");
    expect(wallClock(new Date(next.at), TZ)).toMatchObject({ day: 17, hour: 10, minute: 15 });

    expect((await p.notifications.claim("voice")).length).toBe(2);
    expect(await p.notifications.claim("voice")).toEqual([]);
    expect((await p.notifications.claim("dashboard")).length).toBe(2);
    expect(await p.notifications.markSeen()).toBe(2);
    expect(await p.notifications.list({ unseen: true })).toEqual([]);
  });

  it("catches up a reminder that was missed while the server was off without firing it many times", async () => {
    const p = planner();
    await p.reminders.create({ text: "Agua", at: "2026-12-16T10:15", repeat: "daily" });
    now = new Date("2026-12-20T15:00:00Z");
    expect(await p.reminders.fireDue()).toHaveLength(1);
    const [r] = await p.reminders.list();
    expect(wallClock(new Date(r!.at), TZ)).toMatchObject({ day: 21, hour: 10, minute: 15 });
  });

  it("stores agenda events, reports overlaps and lists by range", async () => {
    const p = planner();
    await p.events.create({ title: "Reunión", start: "2026-12-17T10:00", end: "2026-12-17T11:00" });
    const clash = await p.events.create({ title: "Dentista", start: "2026-12-17T10:30" });
    expect(clash.conflicts.map((e) => e.title)).toEqual(["Reunión"]);
    await p.events.create({ title: "Cumpleaños", start: "2026-12-19", allDay: true });
    expect((await p.events.list({ from: "2026-12-17", to: "2026-12-18" })).map((e) => e.title)).toEqual(["Reunión", "Dentista"]);
    await expect(p.events.create({ title: "x", start: "2026-12-17T10:00", end: "2026-12-17T09:00" })).rejects.toThrow(/termina antes/);

    const today = await p.today();
    expect(today.events).toEqual([]);
    now = new Date("2026-12-17T12:00:00Z");
    expect((await planner().today()).events.map((e) => e.title)).toEqual(["Reunión", "Dentista"]);
  });

  it("keeps long-term memory without duplicates and lets the person edit it", async () => {
    const p = planner();
    const a = await p.memory.add("Prefiere reuniones por la mañana", "assistant");
    const again = await p.memory.add("prefiere reuniones por la manana", "assistant");
    expect(again.id).toBe(a.id);
    const edited = await p.memory.update(a.id, "Prefiere reuniones antes de las 11");
    expect(edited.source).toBe("user");
    expect((await p.memory.list()).map((m) => m.text)).toEqual(["Prefiere reuniones antes de las 11"]);
    await p.memory.remove(a.id);
    expect(await p.memory.list()).toEqual([]);
  });

  it("marks inferred facts and confirms them when the person agrees", async () => {
    const p = planner();
    const guess = await p.memory.add("Toma café sin azúcar", "assistant", "inferred");
    expect(guess.status).toBe("inferred");
    // Guardarlo de nuevo como inferido no lo confirma; como confirmado, sí.
    expect((await p.memory.add("toma cafe sin azucar", "assistant", "inferred")).status).toBe("inferred");
    expect((await p.memory.add("Toma café sin azúcar", "user")).status).toBe("confirmed");
    const other = await p.memory.add("Vive en Santiago", "assistant", "inferred");
    expect((await p.memory.confirm(other.id)).status).toBe("confirmed");
    const third = await p.memory.add("Le gusta el jazz", "assistant", "inferred");
    expect((await p.memory.update(third.id, "Le gusta el jazz y el blues")).status).toBe("confirmed");
    await expect(p.memory.confirm("mem_nada")).rejects.toBeInstanceOf(PlannerNotFoundError);
  });

  it("reads old memory files without a status as confirmed", async () => {
    const file = path.join(dir, "assistant", "memory.json");
    await fs.mkdir(path.dirname(file), { recursive: true });
    const at = now.toISOString();
    await fs.writeFile(file, JSON.stringify({ version: 1, items: [{ id: "mem_viejo", text: "Dato viejo", source: "user", createdAt: at, updatedAt: at }] }));
    expect((await planner().memory.list())[0]?.status).toBe("confirmed");
  });

  it("keeps the three core memory blocks in a fixed order", async () => {
    const p = planner();
    expect((await p.memoryBlocks.list()).map((b) => [b.id, b.text])).toEqual([
      ["persona", ""],
      ["preferencias", ""],
      ["contexto", ""],
    ]);
    await p.memoryBlocks.set("persona", "  Se llama Ivan.  ", "user");
    await p.memoryBlocks.append("persona", "Trabaja en desarrollo.", "assistant");
    await p.memoryBlocks.append("contexto", "Está cerrando social-pilot.", "assistant");
    const blocks = await p.memoryBlocks.list();
    expect(blocks[0]).toMatchObject({ id: "persona", text: "Se llama Ivan.\nTrabaja en desarrollo.", updatedBy: "assistant" });
    expect(blocks[2]?.text).toBe("Está cerrando social-pilot.");
    await expect(p.memoryBlocks.set("persona", "x".repeat(1501), "user")).rejects.toBeInstanceOf(PlannerInputError);
    await expect(p.memoryBlocks.append("persona", "   ", "user")).rejects.toBeInstanceOf(PlannerInputError);
  });

  it("writes the daily journal on the person's local day", async () => {
    const p = planner();
    now = new Date("2026-12-16T02:30:00Z"); // 23:30 del 15 en Santiago
    const late = await p.journal.add("Se decidió usar FTS5", "assistant");
    expect(late.day).toBe("2026-12-15");
    now = new Date("2026-12-16T13:00:00Z");
    await p.journal.add("Revisamos la fase 5", "user");
    now = new Date("2026-12-17T13:00:00Z");
    await p.journal.add("Se fusionó el PR", "assistant");
    expect((await p.journal.recent()).map((e) => e.day)).toEqual(["2026-12-16", "2026-12-17"]);
    expect((await p.journal.list({ from: "2026-12-15", to: "2026-12-15" })).map((e) => e.text)).toEqual(["Se decidió usar FTS5"]);
    expect(await p.journal.list()).toHaveLength(3);
    await p.journal.remove(late.id);
    expect(await p.journal.list()).toHaveLength(2);
  });

  it("ignores a corrupted record instead of failing the whole list", async () => {
    const p = planner();
    await p.tasks.create({ title: "Buena" });
    const file = path.join(dir, "assistant", "tasks.json");
    const data = JSON.parse(await fs.readFile(file, "utf-8"));
    data.items.push({ id: "roto", title: "" });
    await fs.writeFile(file, JSON.stringify(data));
    expect((await p.tasks.list()).map((t) => t.title)).toEqual(["Buena"]);
  });
});
