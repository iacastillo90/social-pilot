import fs from "node:fs/promises";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ConnectRemote, RemoteSession } from "@social-pilot/assistant";
import {
  createApprovalsStore,
  createAuditLog,
  createConnectorStore,
  createCredentialsStore,
  createDraftLog,
  FileQuotaStore,
} from "@social-pilot/core";

import { createApiServer, describeForTelegram } from "@social-pilot/api";

describe("connector routes", () => {
  let dir: string;
  let server: http.Server;
  let base: string;
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const opened: { url: string; token: string | undefined }[] = [];
  let failConnect = false;

  const connect: ConnectRemote = async (url, token) => {
    opened.push({ url, token });
    if (failConnect) throw new Error("connect ECONNREFUSED");
    const session: RemoteSession = {
      listTools: async () => [
        { name: "list_events", description: "Lista eventos", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
        { name: "create_event", description: "Crea un evento", inputSchema: { type: "object" } },
      ],
      callTool: async (tool, args) => {
        calls.push({ tool, args });
        return { text: `ok ${tool}`, isError: false };
      },
      close: async () => undefined,
    };
    return session;
  };

  async function start(withConnectors = true): Promise<void> {
    server = createApiServer({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, { publish_post: 5 }, "America/Santiago"),
      draftLog: createDraftLog(dir),
      ...(withConnectors
        ? { connectors: createConnectorStore({ storageDir: dir }), credentials: createCredentialsStore(dir, undefined), connectorConnect: connect }
        : {}),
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
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "connectors-api-"));
    calls.length = 0;
    opened.length = 0;
    failConnect = false;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("answers 501 when connectors are not configured", async () => {
    await start(false);
    expect((await call("GET", "/api/connectors")).status).toBe(501);
  });

  it("adds a connector with its token, never returns the token and lists its tools with their permission", async () => {
    await start();
    const created = await call("POST", "/api/connectors", { id: "cal", name: "Calendario", url: "http://calendar-bridge:8000/mcp", token: "tok-secret-9876" });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ id: "cal", state: "ok", token: { set: true, masked: "••••9876" } });
    expect(JSON.stringify(created.json)).not.toContain("tok-secret");
    expect(created.json.tools).toEqual([
      { name: "list_events", description: "Lista eventos", decision: "allow", defaultDecision: "allow", readOnly: true },
      { name: "create_event", description: "Crea un evento", decision: "approve", defaultDecision: "approve", readOnly: false },
    ]);
    expect(opened.at(-1)).toEqual({ url: "http://calendar-bridge:8000/mcp", token: "tok-secret-9876" });

    expect((await call("POST", "/api/connectors", { id: "otro", name: "Otro", url: "http://example.com/mcp" })).status).toBe(400);
    expect((await call("POST", "/api/connectors", { id: "cal", name: "Repetido", url: "https://x.example.com" })).status).toBe(400);

    const patched = await call("PATCH", "/api/connectors/cal", { tools: { create_event: "deny" }, token: null });
    expect(patched.json.tools[1].decision).toBe("deny");
    expect(patched.json.token).toEqual({ set: false });
    expect((await call("PATCH", "/api/connectors/cal", { tools: { create_event: "siempre" } })).status).toBe(400);
    expect((await call("PATCH", "/api/connectors/nada", { enabled: false })).status).toBe(404);

    expect((await call("GET", "/api/connectors")).json.connectors).toHaveLength(1);
    expect((await call("DELETE", "/api/connectors/cal")).status).toBe(200);
    expect((await call("GET", "/api/connectors")).json.connectors).toEqual([]);
    expect(await createCredentialsStore(dir, undefined).connectorToken("cal")).toBeUndefined();
  });

  it("reports a server that does not answer and tests it again on demand", async () => {
    await start();
    failConnect = true;
    const created = await call("POST", "/api/connectors", { id: "cal", name: "Calendario", url: "https://cal.example.com/mcp" });
    expect(created.json).toMatchObject({ state: "error", error: "connect ECONNREFUSED", tools: [] });
    failConnect = false;
    expect((await call("POST", "/api/connectors/cal/test", {})).json.state).toBe("ok");
    expect((await call("PATCH", "/api/connectors/cal", { enabled: false })).json.state).toBe("off");
  });

  it("runs an approved connector call from the queue and shows it without a network", async () => {
    await start();
    await call("POST", "/api/connectors", { id: "cal", name: "Calendario", url: "https://cal.example.com/mcp" });
    // Lo que el asistente encola con la herramienta cal__create_event.
    const { ActionService } = await import("@social-pilot/core");
    const service = new ActionService({ approvalsStore: createApprovalsStore(dir), auditLog: createAuditLog(dir), quotaStore: new FileQuotaStore(dir, {}, "America/Santiago") });
    const queued = await service.queueConnectorCall({ connector: "cal", connectorName: "Calendario", tool: "create_event", args: { title: "Dentista" } });

    const listed = (await call("GET", "/api/actions?status=pending")).json.actions;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ type: "connector_call", network: null, payload: { summary: "Calendario · create_event\ntitle: Dentista" } });
    expect(calls).toEqual([]);

    await call("POST", `/api/actions/${queued.id}/approve`, { payloadHash: queued.payloadHash, reviewer: "Iván" });
    const executed = await call("POST", `/api/actions/${queued.id}/execute`, {});
    expect(executed.status).toBe(200);
    expect(executed.json).toMatchObject({ status: "executed", result: { text: "ok create_event" } });
    expect(calls).toEqual([{ tool: "create_event", args: { title: "Dentista" } }]);

    expect(describeForTelegram(executed.json, "America/Santiago")).toMatch(/^Acción de un conector\nCalendario · create_event\ntitle: Dentista\n\nVence: /);
  });
});
