import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApprovalsStore, createAuditLog, createPlanner, type Planner } from "@social-pilot/core";

import { createInProcessToolProvider, looksSecret, type InProcessToolProvider } from "../src/index.js";

describe("assistant tools over MCP", () => {
  let dir: string;
  let planner: Planner;
  let tools: InProcessToolProvider;
  const pages = new Map<string, Response>();

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "assistant-tools-"));
    planner = createPlanner({ storageDir: dir, timeZone: "America/Santiago", now: () => new Date("2026-12-16T13:00:00Z") });
    tools = createInProcessToolProvider({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      planner,
      webSearch: { provider: "searxng", url: "http://searx.test" },
      webFetch: async (input) => pages.get(String(input).split("?")[0] as string) ?? new Response("no", { status: 404 }),
    });
  });

  afterEach(async () => {
    await tools.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(await tools.callTool(name, args));

  it("marks deletes as destructive so the policy asks before running them", async () => {
    const listed = new Map((await tools.listTools()).map((t) => [t.name, t]));
    for (const name of ["task_delete", "note_delete", "event_delete", "memory_forget"]) {
      expect(listed.get(name)?.annotations).toMatchObject({ destructiveHint: true });
    }
    expect(listed.get("task_create")?.annotations).toMatchObject({ destructiveHint: false, readOnlyHint: false });
    expect(listed.get("web_read")?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
  });

  it("manages tasks with local dates the model can read aloud", async () => {
    const { task } = await call("task_create", { title: "Llamar al banco", due: "2026-12-17T09:30" });
    expect(task.due).toBe("2026-12-17T12:30:00.000Z");
    expect(task.local.due).toMatch(/17.*09:30/);
    await call("task_update", { taskId: task.id, status: "done" });
    expect((await call("tasks_list")).tasks).toEqual([]);
    expect((await call("tasks_list", { status: "done" })).tasks).toHaveLength(1);
    await expect(call("task_update", { taskId: "task_x", title: "x" })).rejects.toThrow(/No existe tarea/);
    await expect(call("task_create", { title: "x", due: "el jueves a las nueve" })).rejects.toThrow(/no es una fecha válida/);
  });

  it("schedules reminders and agenda events, and reports overlaps", async () => {
    const { reminder } = await call("reminder_create", { text: "Regar las plantas", at: "2026-12-16T19:00", repeat: "daily" });
    expect(reminder.local.at).toMatch(/19:00/);
    expect((await call("reminders_list")).reminders).toHaveLength(1);

    await call("event_create", { title: "Reunión", start: "2026-12-17T10:00", end: "2026-12-17T11:00" });
    const second = await call("event_create", { title: "Médico", start: "2026-12-17T10:30" });
    expect(second.conflicts.map((c: { title: string }) => c.title)).toEqual(["Reunión"]);
    const agenda = await call("agenda_list", { from: "2026-12-17", to: "2026-12-18" });
    expect(agenda.events.map((e: { title: string }) => e.title)).toEqual(["Reunión", "Médico"]);
  });

  it("remembers preferences but never secrets", async () => {
    await call("memory_save", { text: "Le gusta el café sin azúcar" });
    expect((await call("memory_list")).memories.map((m: { text: string }) => m.text)).toEqual(["Le gusta el café sin azúcar"]);
    await expect(call("memory_save", { text: "Su contraseña del banco es hunter2" })).rejects.toThrow(/No guardo/);
    expect(looksSecret("tarjeta 4111 1111 1111 1111")).toBe(true);
    expect(looksSecret("Vive en Santiago")).toBe(false);
  });

  it("keeps inferred facts apart until the user confirms them", async () => {
    const { memory } = await call("memory_save", { text: "Prefiere el té verde", inferred: true });
    expect(memory.status).toBe("inferred");
    expect((await call("memory_list")).memories).toEqual([{ id: memory.id, text: "Prefiere el té verde", status: "inferred" }]);
    expect((await call("memory_confirm", { memoryId: memory.id })).memory.status).toBe("confirmed");
  });

  it("writes core blocks and the journal, and finds them later", async () => {
    await call("memory_block_append", { block: "contexto", line: "Está preparando la mudanza a Valdivia" });
    await expect(call("memory_block_append", { block: "persona", line: "Su PIN es 1234" })).rejects.toThrow(/No guardo/);
    const replaced = await call("memory_block_replace", { block: "contexto", text: "Mudanza a Valdivia en marzo" });
    expect(replaced.block).toMatchObject({ id: "contexto", text: "Mudanza a Valdivia en marzo" });
    await call("journal_add", { text: "Se reservó el camión de la mudanza" });
    expect((await call("journal_list")).entries.map((e: { day: string }) => e.day)).toEqual(["2026-12-16"]);
    expect((await call("journal_list", { from: "2026-12-01", to: "2026-12-10" })).entries).toEqual([]);

    const found = await call("memory_search", { query: "camion mudanza" });
    expect(found.results[0]).toMatchObject({ kind: "journal" });
    expect((await call("memory_search", { query: "camion", kinds: ["note"] })).results).toEqual([]);

    const listed = new Map((await tools.listTools()).map((t) => [t.name, t]));
    expect(listed.get("memory_block_replace")?.annotations).toMatchObject({ destructiveHint: true });
    // Las conversaciones pueden repetir algo leído en la web: el resultado no es confiable.
    expect(listed.get("memory_search")?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
  });

  it("searches and reads public pages, and refuses private addresses", async () => {
    pages.set("http://searx.test/search", Response.json({ results: [{ title: "Receta", url: "https://recetas.example/pan", content: "Pan casero" }] }));
    pages.set("https://recetas.example/pan", new Response("<title>Pan</title><article><p>Harina y agua.</p></article>", { headers: { "content-type": "text/html" } }));
    expect((await call("web_search", { query: "pan casero" })).results).toEqual([{ title: "Receta", url: "https://recetas.example/pan", snippet: "Pan casero" }]);
    expect(await call("web_read", { url: "https://recetas.example/pan" })).toMatchObject({ title: "Pan", text: "Harina y agua.", truncated: false });
    await expect(call("web_read", { url: "http://192.168.1.1/admin" })).rejects.toThrow(/locales o privadas/);
  });
});
