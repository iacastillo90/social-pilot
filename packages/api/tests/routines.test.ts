/* eslint-disable @typescript-eslint/no-explicit-any -- respuestas JSON en tests */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ConversationRepository, type ChatRequest, type ChatResult, type ChatStreamEvent, type LlmClient } from "@social-pilot/assistant";
import {
  createApprovalsStore,
  createAuditLog,
  createDraftLog,
  createPlanner,
  createProactivityStore,
  createRoutineRunLog,
  createRoutineStore,
  FileQuotaStore,
  ROUTINE_TEMPLATE,
} from "@social-pilot/core";

import { createApiServer, type ApiServer } from "@social-pilot/api";

const TZ = "America/Santiago";

/** LLM falso: responde en orden y guarda lo que recibió. Nunca sale a internet. */
function scriptedLlm(steps: Array<(request: ChatRequest) => Partial<ChatResult>>): LlmClient & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  const next = (request: ChatRequest): ChatResult => {
    requests.push(request);
    const step = steps.shift();
    if (!step) throw new Error("sin más respuestas");
    return { content: "", toolCalls: [], model: "fake", ...step(request) };
  };
  return {
    requests,
    complete: async () => {
      throw new Error("no se usa");
    },
    chat: async (request) => next(request),
    stream: async function* (request): AsyncGenerator<ChatStreamEvent> {
      const result = next(request);
      if (result.content) yield { type: "text", delta: result.content };
      yield { type: "done", result };
    },
  };
}

describe("routine routes", () => {
  let dir: string;
  let server: ApiServer;
  let base: string;
  let now: Date;

  async function start(llm: LlmClient | undefined, withRoutines = true): Promise<void> {
    const planner = createPlanner({ storageDir: dir, timeZone: TZ, now: () => now });
    await planner.tasks.create({ title: "Pagar la luz", due: "2026-12-17T18:00" });
    server = createApiServer({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, { publish_post: 5 }, TZ),
      draftLog: createDraftLog(dir),
      ...(llm ? { llm } : {}),
      conversations: new ConversationRepository({ storageDir: dir }),
      planner,
      timeZone: TZ,
      now: () => now,
      ...(withRoutines
        ? {
            routines: {
              store: createRoutineStore({ storageDir: dir }),
              runs: createRoutineRunLog({ storageDir: dir }),
              proactivity: createProactivityStore({ storageDir: dir }),
            },
          }
        : {}),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  }

  async function call(method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: await res.json() };
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "routines-api-"));
    now = new Date("2026-12-17T12:00:00Z");
  });

  afterEach(async () => {
    await server.routines?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("answers 501 when routines are not configured", async () => {
    await start(undefined, false);
    expect((await call("GET", "/routines")).status).toBe(501);
    expect((await call("GET", "/proactivity")).status).toBe(501);
    expect(server.routines).toBeUndefined();
  });

  it("creates, edits, toggles, lists and deletes routines in YAML", async () => {
    await start(scriptedLlm([]));
    const empty = await call("GET", "/routines");
    expect(empty.json).toMatchObject({ routines: [], errors: [] });
    expect(empty.json.template).toContain("schedule:");
    expect(empty.json.templates.inbox).toContain("inbox_list");

    const created = await call("POST", "/routines", { yaml: ROUTINE_TEMPLATE });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ id: "resumen-de-la-manana", enabled: true, nextRunAt: "2026-12-18T11:00:00.000Z", lastRun: null, running: false });

    const bad = await call("POST", "/routines", { yaml: "id: x\nname: X\nschedule: nunca\nprompt: hola" });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/^id:/);
    expect((await call("POST", "/routines", { yaml: ROUTINE_TEMPLATE })).status).toBe(400);

    const edited = await call("PUT", "/routines/resumen-de-la-manana", { yaml: ROUTINE_TEMPLATE.replace('schedule: "0 8 * * 1-5"', 'schedule: "0 20 * * *"') });
    expect(edited.json).toMatchObject({ schedule: "0 20 * * *", nextRunAt: "2026-12-17T23:00:00.000Z" });

    const off = await call("PATCH", "/routines/resumen-de-la-manana", { enabled: false });
    expect(off.json).toMatchObject({ enabled: false, nextRunAt: null });
    expect((await call("PATCH", "/routines/resumen-de-la-manana", { enabled: "no" })).status).toBe(400);
    expect((await call("GET", "/routines/no-existe")).status).toBe(404);

    await fs.writeFile(path.join(dir, "assistant", "routines", "rota.yaml"), "id: [");
    expect((await call("GET", "/routines")).json.errors).toEqual([{ file: "rota.yaml", error: expect.stringMatching(/YAML no es válido/) }]);

    expect((await call("DELETE", "/routines/resumen-de-la-manana")).json).toEqual({ ok: true });
    expect((await call("DELETE", "/routines/resumen-de-la-manana")).status).toBe(404);
  });

  it("runs a routine on demand with the real read tools and leaves a notice", async () => {
    const llm = scriptedLlm([
      () => ({ toolCalls: [{ id: "c1", name: "tasks_list", arguments: {} }] }),
      (request) => {
        const result = request.messages.at(-1)?.content ?? "";
        return { content: result.includes("Pagar la luz") ? "Lo urgente hoy: pagar la luz." : "No encontré tareas." };
      },
    ]);
    await start(llm);
    await call("POST", "/routines", { yaml: ROUTINE_TEMPLATE });

    // Sin JSON no corre: un formulario de otra página no puede dispararla (CSRF).
    const forged = await fetch(`${base}/routines/resumen-de-la-manana/run`, { method: "POST", headers: { "content-type": "text/plain" }, body: "x" });
    expect(forged.status).toBe(415);
    expect(llm.requests).toHaveLength(0);

    const started = await call("POST", "/routines/resumen-de-la-manana/run", {});
    expect(started.status).toBe(202);
    expect(started.json.run).toMatchObject({ status: "running", trigger: "manual" });
    await server.routines?.idle();

    const tools = llm.requests[0]?.tools?.map((t) => t.name) ?? [];
    expect(tools).toContain("tasks_list");
    expect(tools).not.toContain("task_create");
    expect(tools).not.toContain("linkedin_draft_post");
    expect(tools).not.toContain("background_task_start");

    const runs = await call("GET", "/routines/runs");
    expect(runs.json.runs[0]).toMatchObject({ status: "done", output: "Lo urgente hoy: pagar la luz.", routineId: "resumen-de-la-manana" });
    expect((await call("GET", "/routines/runs?routineId=otra")).json.runs).toEqual([]);
    expect((await call("GET", "/routines")).json.routines[0].lastRun).toMatchObject({ status: "done" });
    expect((await call("GET", "/notifications")).json.notifications[0]).toMatchObject({ kind: "routine", title: "Resumen de la mañana: Lo urgente hoy: pagar la luz." });
    // La corrida tiene su conversación, pero no se mezcla con el historial del chat.
    expect((await call("GET", "/conversations")).json.conversations).toEqual([]);
    expect((await call("GET", "/conversations?channel=routine")).json.conversations).toHaveLength(1);

    // Las herramientas del chat incluyen las de tareas en segundo plano.
    const chatTools = (await call("GET", "/assistant/tools")).json.tools.map((t: { name: string; decision: string }) => [t.name, t.decision]);
    expect(chatTools).toEqual(expect.arrayContaining([["background_task_start", "allow"], ["routine_create", "confirm"]]));
  });

  it("stores the proactivity settings", async () => {
    await start(scriptedLlm([]));
    expect((await call("GET", "/proactivity")).json).toEqual({ quietHours: { start: "22:00", end: "08:00" }, review: { enabled: true, everyMinutes: 30, lookaheadMinutes: 60 } });
    const saved = await call("PUT", "/proactivity", { quietHours: { start: "23:30", end: "07:00" }, review: { enabled: false, everyMinutes: 60, lookaheadMinutes: 30 } });
    expect(saved.json.quietHours).toEqual({ start: "23:30", end: "07:00" });
    const bad = await call("PUT", "/proactivity", { quietHours: { start: "7am", end: "07:00" }, review: saved.json.review });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/HH:MM/);
  });
});
