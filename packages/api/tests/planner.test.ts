import fs from "node:fs/promises";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApprovalsStore, createAuditLog, createDeviceRegistry, createDraftLog, createPlanner, FileQuotaStore, type Planner } from "@social-pilot/core";

import { createApiServer } from "@social-pilot/api";

describe("planner routes", () => {
  let dir: string;
  let server: http.Server;
  let base: string;
  let planner: Planner;
  let now: Date;

  async function start(withPlanner = true): Promise<void> {
    server = createApiServer({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, { publish_post: 5, message_reply: 5, profile_update: 5 }, "America/Santiago"),
      draftLog: createDraftLog(dir),
      ...(withPlanner ? { planner, devices: createDeviceRegistry({ storageDir: dir }) } : {}),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- cada ruta devuelve un JSON distinto
  async function call(method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: await res.json() };
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "planner-api-"));
    now = new Date("2026-12-16T12:00:00Z");
    planner = createPlanner({ storageDir: dir, timeZone: "America/Santiago", now: () => now });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("creates, edits, lists and deletes tasks", async () => {
    await start();
    const created = await call("POST", "/api/planner/tasks", { title: "Pagar la luz", due: "2026-12-18T10:00" });
    expect(created.status).toBe(201);
    expect(created.json.due).toBe("2026-12-18T13:00:00.000Z");

    const done = await call("PATCH", `/api/planner/tasks/${created.json.id}`, { status: "done" });
    expect(done.json.status).toBe("done");

    expect((await call("GET", "/api/planner/tasks?status=open")).json.tasks).toHaveLength(0);
    expect((await call("GET", "/api/planner/tasks")).json.tasks).toHaveLength(1);

    expect((await call("DELETE", `/api/planner/tasks/${created.json.id}`)).status).toBe(200);
    expect((await call("DELETE", `/api/planner/tasks/${created.json.id}`)).status).toBe(404);
  });

  it("rejects invalid input with 400", async () => {
    await start();
    expect((await call("POST", "/api/planner/tasks", { title: "" })).status).toBe(400);
    expect((await call("POST", "/api/planner/reminders", { text: "Llamar", at: "el jueves" })).status).toBe(400);
    expect((await call("POST", "/api/planner/notes", { title: "x", extra: 1 })).status).toBe(400);
  });

  it("searches notes and edits the long-term memory", async () => {
    await start();
    await call("POST", "/api/planner/notes", { title: "Receta de empanadas", body: "Carne cortada a cuchillo" });
    expect((await call("GET", "/api/planner/notes?q=cuchillo")).json.notes).toHaveLength(1);

    const saved = await call("POST", "/api/planner/memory", { text: "Prefiere reuniones por la tarde" });
    expect(saved.json.source).toBe("user");
    const edited = await call("PATCH", `/api/planner/memory/${saved.json.id}`, { text: "Prefiere reuniones después de las 15" });
    expect(edited.json.text).toBe("Prefiere reuniones después de las 15");
    expect((await call("GET", "/api/planner/memory")).json.memory).toHaveLength(1);
  });

  it("confirms inferred facts, edits the core blocks and the journal, and searches all of it", async () => {
    await start();
    const guess = await planner.memory.add("Toma mate a la mañana", "assistant", "inferred");
    expect((await call("PATCH", `/api/planner/memory/${guess.id}`, { status: "confirmed" })).json.status).toBe("confirmed");
    expect((await call("PATCH", `/api/planner/memory/${guess.id}`, {})).status).toBe(400);

    const block = await call("PUT", "/api/planner/memory-blocks/preferencias", { text: "Respuestas cortas." });
    expect(block.json).toMatchObject({ id: "preferencias", text: "Respuestas cortas.", updatedBy: "user" });
    expect((await call("PUT", "/api/planner/memory-blocks/otro", { text: "x" })).status).toBe(404);
    expect((await call("GET", "/api/planner/memory-blocks")).json.blocks.map((b: { id: string }) => b.id)).toEqual(["persona", "preferencias", "contexto"]);

    const entry = await call("POST", "/api/planner/journal", { text: "Se compró el regalo de Ana" });
    expect(entry.status).toBe(201);
    expect((await call("GET", "/api/planner/journal")).json.journal).toHaveLength(1);
    expect((await call("GET", "/api/planner/journal?from=2026-12-01&to=2026-12-10")).json.journal).toEqual([]);
    expect((await call("GET", "/api/planner/journal?from=ayer")).status).toBe(400);

    const found = await call("GET", "/api/planner/search?q=regalo%20ana");
    expect(found.json.results[0]).toMatchObject({ kind: "journal", ref: entry.json.id });
    expect((await call("GET", "/api/planner/search?q=mate&kinds=fact")).json.results).toHaveLength(1);
    expect((await call("GET", "/api/planner/search?q=")).status).toBe(400);
    expect((await call("GET", "/api/planner/search?q=x&kinds=otra")).status).toBe(400);

    expect((await call("DELETE", `/api/planner/journal/${entry.json.id}`)).json.ok).toBe(true);
  });

  it("turns due reminders into notifications the dashboard can mark as seen", async () => {
    await start();
    const reminder = await call("POST", "/api/planner/reminders", { text: "Sacar la basura", at: "2026-12-16T09:30" });
    expect(reminder.status).toBe(201);
    now = new Date("2026-12-16T12:31:00Z");
    await planner.reminders.fireDue();

    const unseen = await call("GET", "/api/notifications?unseen=1");
    expect(unseen.json.notifications).toHaveLength(1);
    expect(unseen.json.notifications[0].title).toContain("Sacar la basura");

    await call("POST", "/api/notifications/seen", {});
    expect((await call("GET", "/api/notifications?unseen=1")).json.notifications).toHaveLength(0);
  });

  it("stores the per-tool approval policy", async () => {
    await start();
    expect((await call("GET", "/api/assistant/policy")).json.decisions).toEqual({});
    const saved = await call("PUT", "/api/assistant/policy", { decisions: { web_search: "deny", task_delete: "allow" } });
    expect(saved.json.decisions).toEqual({ web_search: "deny", task_delete: "allow" });
    expect(await planner.toolDecisions.get()).toEqual({ web_search: "deny", task_delete: "allow" });
    expect((await call("PUT", "/api/assistant/policy", { decisions: { web_search: "maybe" } })).status).toBe(400);
  });

  it("registers voice devices and shows each token only once", async () => {
    await start();
    const created = await call("POST", "/api/devices", { name: "Living" });
    expect(created.status).toBe(201);
    expect(created.json.token).toMatch(/^spd_/);
    const listed = await call("GET", "/api/devices");
    expect(listed.json.devices).toHaveLength(1);
    expect(JSON.stringify(listed.json)).not.toContain(created.json.token);
    expect((await call("PATCH", `/api/devices/${created.json.device.id}`, { name: "Cocina" })).json.name).toBe("Cocina");
    expect((await call("POST", "/api/devices", { name: "" })).status).toBe(400);
    expect((await call("DELETE", `/api/devices/${created.json.device.id}`)).status).toBe(200);
    expect((await call("DELETE", `/api/devices/${created.json.device.id}`)).status).toBe(404);
  });

  it("answers 501 without a planner", async () => {
    await start(false);
    expect((await call("GET", "/api/planner/tasks")).status).toBe(501);
    expect((await call("GET", "/api/devices")).status).toBe(501);
  });
});
