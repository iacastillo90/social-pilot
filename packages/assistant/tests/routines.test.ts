import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createPlanner,
  createProactivityStore,
  createRoutineRunLog,
  createRoutineStore,
  ROUTINE_TEMPLATE,
  type Planner,
  type ProactivityStore,
  type RoutineRunLog,
  type RoutineStore,
} from "@social-pilot/core";

import {
  Assistant,
  ConversationRepository,
  RoutineBusyError,
  RoutineEngine,
  RoutineNotReadyError,
  routineIdFrom,
  withRoutineTools,
  type LlmClient,
  type ToolProvider,
} from "../src/index.js";
import { call, scriptedLlm } from "./helpers.js";

const TZ = "America/Santiago";
let dir: string;
let now: Date;
let planner: Planner;
let routines: RoutineStore;
let runs: RoutineRunLog;
let proactivity: ProactivityStore;
let repository: ConversationRepository;

const baseTools: ToolProvider = {
  listTools: vi.fn(async () => [
    { name: "tasks_list", description: "Lista tareas", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, openWorldHint: false } },
    { name: "memory_add", description: "Guarda", inputSchema: { type: "object" }, annotations: { readOnlyHint: false, openWorldHint: false } },
    { name: "task_delete", description: "Borra", inputSchema: { type: "object" }, annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false } },
  ]),
  callTool: vi.fn(async (name: string) => (name === "tasks_list" ? '[{"title":"Pagar la luz"}]' : "ok")),
};

function setup(llm: Pick<LlmClient, "chat" | "stream">, options: { ready?: () => Promise<boolean>; runTimeoutMs?: number; maxConcurrent?: number } = {}) {
  // Las herramientas necesitan el motor y el motor necesita al asistente que las usa.
  const ref: { engine?: RoutineEngine } = {};
  const tools = withRoutineTools(
    baseTools,
    { startBackground: (input) => ref.engine!.startBackground(input), view: () => ref.engine!.view() },
    routines,
    runs,
  );
  const assistant = new Assistant({ llm, tools, repository, planner, timeZone: TZ, now: () => now });
  const engine = new RoutineEngine({ assistant, routines, runs, proactivity, planner, timeZone: TZ, now: () => now, ...options });
  ref.engine = engine;
  return { engine, assistant, tools };
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "routine-engine-"));
  now = new Date("2026-12-17T11:00:20Z"); // jueves 08:00 en Santiago
  planner = createPlanner({ storageDir: dir, timeZone: TZ, now: () => now });
  routines = createRoutineStore({ storageDir: dir });
  runs = createRoutineRunLog({ storageDir: dir });
  proactivity = createProactivityStore({ storageDir: dir });
  repository = new ConversationRepository({ storageDir: dir, now: () => now });
  await proactivity.set({ quietHours: { start: "22:00", end: "07:00" }, review: { enabled: false, everyMinutes: 30, lookaheadMinutes: 60 } });
  vi.mocked(baseTools.callTool).mockClear();
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("RoutineEngine", () => {
  it("runs a due routine once, read-only, and leaves its result as a notice", async () => {
    await routines.create(ROUTINE_TEMPLATE);
    const llm = scriptedLlm([
      { toolCalls: [call("c1", "tasks_list"), call("c2", "task_delete", { id: "t1" })] },
      { content: "## Hoy\n**Lo urgente**: pagar la luz." },
    ]);
    const { engine } = setup(llm);

    const { started } = await engine.tick();
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ routineId: "resumen-de-la-manana", trigger: "schedule", slot: "2026-12-17T08:00" });
    await engine.idle();

    // Solo herramientas de lectura y nada que lance más trabajo.
    expect(llm.requests[0]?.tools?.map((t) => t.name)).toEqual(["tasks_list", "background_task_list", "routine_list"]);
    expect(llm.requests[0]?.messages[0]?.content).toContain("sin la persona delante");
    // Lo que el modelo pide fuera de lo permitido no corre.
    expect(vi.mocked(baseTools.callTool).mock.calls.map((c) => c[0])).toEqual(["tasks_list"]);

    const [run] = await runs.list();
    expect(run).toMatchObject({ status: "done", output: "## Hoy\n**Lo urgente**: pagar la luz.", conversationId: run!.id });
    const conversation = await repository.require(run!.id);
    expect(conversation.channel).toBe("routine");

    const [notice] = await planner.notifications.list();
    expect(notice).toMatchObject({ kind: "routine", refId: run!.id, title: "Resumen de la mañana: Hoy" });

    // El mismo minuto no vuelve a correr, ni en otro motor (otro proceso o un reinicio).
    now = new Date("2026-12-17T11:00:50Z");
    expect((await engine.tick()).started).toHaveLength(0);
    expect((await setup(scriptedLlm([])).engine.tick()).started).toHaveLength(0);
  });

  it("lets a routine write when allowed, but never what needs a yes", async () => {
    await routines.createFrom({ id: "notas", name: "Notas", schedule: "0 8 * * *", prompt: "Anotá algo.", allowWrites: true });
    const llm = scriptedLlm([{ toolCalls: [call("c1", "memory_add", { text: "x" }), call("c2", "task_delete", { id: "t1" })] }, { content: "Listo." }]);
    const { engine } = setup(llm);
    await engine.tick();
    await engine.idle();

    expect(llm.requests[0]?.tools?.map((t) => t.name)).toEqual(["tasks_list", "memory_add", "task_delete", "background_task_list", "routine_list"]);
    expect(vi.mocked(baseTools.callTool).mock.calls.map((c) => c[0])).toEqual(["memory_add"]);
    const refused = llm.requests[1]?.messages.at(-1)?.content ?? "";
    expect(refused).toContain("pide un sí de la persona y ahora no está");
    expect((await runs.list())[0]?.status).toBe("done");
  });

  it("holds the notice until quiet hours end", async () => {
    now = new Date("2026-12-18T02:00:10Z"); // 23:00 del jueves
    await routines.createFrom({ id: "noche", name: "Noche", schedule: "0 23 * * *", prompt: "Resumí el día." });
    const { engine } = setup(scriptedLlm([{ content: "Día tranquilo." }]));
    await engine.tick();
    await engine.idle();
    expect(await planner.notifications.list()).toEqual([]);
    now = new Date("2026-12-18T10:00:00Z"); // 07:00
    expect((await planner.notifications.list())[0]?.title).toBe("Noche: Día tranquilo.");
  });

  it("records failures and timeouts", async () => {
    await routines.create(ROUTINE_TEMPLATE);
    const failing = setup({
      chat: async () => {
        throw new Error("Sin conexión con el proveedor");
      },
      stream: async function* () {
        yield* [];
        throw new Error("no");
      },
    });
    await failing.engine.tick();
    await failing.engine.idle();
    expect((await runs.list())[0]).toMatchObject({ status: "failed", error: "Sin conexión con el proveedor" });
    expect((await planner.notifications.list())[0]?.title).toBe("No se pudo completar «Resumen de la mañana»: Sin conexión con el proveedor");

    const hanging = setup(
      {
        chat: (request) =>
          new Promise((_, reject) => request.signal?.addEventListener("abort", () => reject(new Error("aborted")))),
        stream: async function* () {
          yield* [];
        },
      },
      { runTimeoutMs: 30 },
    );
    const run = await hanging.engine.runNow("resumen-de-la-manana");
    await hanging.engine.idle();
    expect((await runs.get(run.id))?.error).toMatch(/Tardó más de 0 minutos/);
  });

  it("runs on demand, refuses when busy or not configured, and recovers after a crash", async () => {
    await routines.create(ROUTINE_TEMPLATE);
    const notReady = setup(scriptedLlm([]), { ready: async () => false });
    await expect(notReady.engine.runNow("resumen-de-la-manana")).rejects.toBeInstanceOf(RoutineNotReadyError);
    expect((await notReady.engine.tick()).started).toEqual([]);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = setup(
      {
        chat: async () => {
          await gate;
          return { content: "Hecho.", toolCalls: [], model: "fake" };
        },
        stream: async function* () {
          yield* [];
        },
      },
      { maxConcurrent: 1 },
    );
    const run = await slow.engine.runNow("resumen-de-la-manana");
    expect(run.trigger).toBe("manual");
    expect((await slow.engine.view()).routines[0]?.running).toBe(true);
    await expect(slow.engine.runNow("resumen-de-la-manana")).rejects.toBeInstanceOf(RoutineBusyError);
    await expect(slow.engine.startBackground({ title: "Otra", instructions: "x" })).rejects.toThrow(/demasiadas/);
    release();
    await slow.engine.idle();
    expect((await runs.get(run.id))?.output).toBe("Hecho.");

    // Lo que quedó "running" de antes de arrancar se marca fallido una sola vez, antes de correr nada.
    await runs.start({ kind: "background", title: "Colgada", trigger: "assistant", startedAt: now.toISOString() });
    const fresh = setup(scriptedLlm([]));
    expect((await fresh.engine.recover()).map((r) => r.title)).toEqual(["Colgada"]);
    expect(await fresh.engine.recover()).toHaveLength(1);
    expect((await runs.list()).find((r) => r.title === "Colgada")?.status).toBe("failed");
  });

  it("starts background tasks and creates routines from the assistant's tools", async () => {
    const llm = scriptedLlm([{ content: "Comparé tres opciones: la mejor es la B." }]);
    const { engine, tools } = setup(llm);
    const names = (await tools.listTools()).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["background_task_start", "background_task_list", "routine_list", "routine_create"]));
    const createTool = (await tools.listTools()).find((t) => t.name === "routine_create");
    expect(createTool?.annotations?.destructiveHint).toBe(true);

    const started = JSON.parse(await tools.callTool("background_task_start", { title: "Comparar planes", instructions: "Compará los planes de internet." }));
    await engine.idle();
    expect((await runs.get(started.id))).toMatchObject({ kind: "background", status: "done", output: "Comparé tres opciones: la mejor es la B." });
    expect((await planner.notifications.list())[0]?.title).toBe("Comparar planes: Comparé tres opciones: la mejor es la B.");
    expect(JSON.parse(await tools.callTool("background_task_list", {}))[0]).toMatchObject({ title: "Comparar planes", status: "done" });

    const created = JSON.parse(await tools.callTool("routine_create", { name: "Cierre del día", schedule: "30 19 * * *", prompt: "Resumí lo que hice." }));
    expect(created.id).toBe("cierre-del-dia");
    await expect(tools.callTool("routine_create", { name: "Mala", schedule: "todos los días", prompt: "x" })).rejects.toThrow(/schedule/);
    expect(JSON.parse(await tools.callTool("routine_list", {}))).toEqual([
      { id: "cierre-del-dia", name: "Cierre del día", schedule: "30 19 * * *", enabled: true, nextRunAt: "2026-12-17T22:30:00.000Z" },
    ]);
    expect(await tools.callTool("tasks_list", {})).toContain("Pagar la luz");
  });

  it("runs the periodic review even without a model, and not more often than set", async () => {
    await proactivity.set({ quietHours: null, review: { enabled: true, everyMinutes: 30, lookaheadMinutes: 60 } });
    await planner.events.create({ title: "Dentista", start: "2026-12-17T08:30" });
    const { engine } = setup(scriptedLlm([]), { ready: async () => false });
    expect((await engine.tick()).reviewed).toBe(1);
    await planner.events.create({ title: "Café", start: "2026-12-17T08:45" });
    now = new Date(now.getTime() + 10 * 60_000);
    expect((await engine.tick()).reviewed).toBe(0);
    now = new Date(now.getTime() + 25 * 60_000);
    expect((await engine.tick()).reviewed).toBe(1);
    await engine.close();
    expect((await engine.tick()).reviewed).toBe(0);
  });
});

describe("routineIdFrom", () => {
  it("makes a valid id from any name", () => {
    expect(routineIdFrom("Resumen de la mañana")).toBe("resumen-de-la-manana");
    expect(routineIdFrom("2 veces por día")).toBe("rutina-2-veces-por-dia");
    expect(routineIdFrom("¡!")).toBe("rutina");
  });
});
