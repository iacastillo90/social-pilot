import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import {
  ActionService,
  createApprovalsStore,
  createAuditLog,
  createConnectorStore,
  createCredentialsStore,
  FileQuotaStore,
  UncertainResultError,
} from "@social-pilot/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ConnectorHub,
  connectorResultText,
  createStreamableHttpConnect,
  createToolPolicy,
  toolTrust,
  withConnectors,
  type ToolProvider,
} from "../src/index.js";

type FakeCalendar = { url: string; events: string[]; authHeaders: (string | undefined)[]; close: () => Promise<void> };

/** Servidor MCP de prueba por Streamable HTTP (como el de un calendario), en este proceso. */
async function startFakeCalendar(token: string): Promise<FakeCalendar> {
  const events: string[] = ["Reunión lunes"];
  const authHeaders: (string | undefined)[] = [];
  const handle = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    authHeaders.push(req.headers.authorization);
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.statusCode = 401;
      res.end("unauthorized");
      return;
    }
    const server = new McpServer({ name: "fake-calendar", version: "1.0.0" });
    server.registerTool("list_events", { description: "Lista eventos", inputSchema: {}, annotations: { readOnlyHint: true } }, async () => ({
      content: [{ type: "text", text: events.join("\n") }],
    }));
    server.registerTool(
      "create_event",
      { description: "Crea un evento", inputSchema: { title: z.string() }, annotations: { readOnlyHint: false } },
      async ({ title }) => {
        events.push(title);
        return { content: [{ type: "text", text: `Creado: ${title}` }] };
      },
    );
    server.registerTool("delete_all", { description: "Borra todo", inputSchema: {}, annotations: { destructiveHint: true } }, async () => {
      events.length = 0;
      return { content: [{ type: "text", text: "Borrado" }] };
    });
    server.registerTool("broken", { description: "Siempre falla", inputSchema: {}, annotations: { readOnlyHint: true } }, async () => ({
      content: [{ type: "text", text: "Calendario no disponible" }],
      isError: true,
    }));
    const transport = new StreamableHTTPServerTransport();
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  };
  const httpServer = http.createServer((req, res) => void handle(req, res));
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    events,
    authHeaders,
    close: () => new Promise<void>((resolve) => httpServer.close(() => resolve())),
  };
}

const own: ToolProvider = {
  listTools: async () => [{ name: "plan_list", description: "Plan", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, openWorldHint: false } }],
  callTool: async (name) => `propia:${name}`,
};

describe("ConnectorHub with a real MCP server over Streamable HTTP", () => {
  let dir: string;
  let calendar: FakeCalendar;
  let hub: ConnectorHub;
  let service: ActionService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "hub-test-"));
    calendar = await startFakeCalendar("tok-calendar-1234");
    const store = createConnectorStore({ storageDir: dir });
    const credentials = createCredentialsStore(dir, undefined);
    await store.create({ id: "cal", name: "Calendario", url: calendar.url });
    await credentials.setConnectorToken("cal", "tok-calendar-1234");
    hub = new ConnectorHub({ store, credentials, queue: (input) => service.queueConnectorCall(input), timeoutMs: 5000 });
    service = new ActionService({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, {}, "America/Santiago"),
      executeConnectorCall: (payload) => hub.execute(payload),
    });
  });

  afterEach(async () => {
    await hub.close();
    await calendar.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("lists remote tools with the connector prefix and marks every result as untrusted", async () => {
    const tools = await withConnectors(own, hub).listTools();
    expect(tools.map((t) => t.name)).toEqual(["plan_list", "cal__list_events", "cal__create_event", "cal__delete_all", "cal__broken"]);
    const list = tools.find((t) => t.name === "cal__list_events")!;
    expect(list.description).toBe("[Calendario] Lista eventos");
    expect(toolTrust(list)).toEqual({ untrustedOutput: true, readOnly: true });
    const create = tools.find((t) => t.name === "cal__create_event")!;
    expect(create.description).toMatch(/cola hasta que el usuario la apruebe/);
    expect(create.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, openWorldHint: true });
    // Las de escritura van a la cola, así que no piden además un "sí" en el chat.
    expect(createToolPolicy().decide(tools.find((t) => t.name === "cal__delete_all")!)).toBe("allow");
    expect(calendar.authHeaders.every((h) => h === "Bearer tok-calendar-1234")).toBe(true);
  });

  it("runs reads directly and sends writes to the queue until a human approves them", async () => {
    const tools = withConnectors(own, hub);
    expect(await tools.callTool("plan_list", {})).toBe("propia:plan_list");
    expect(await tools.callTool("cal__list_events", {})).toBe("Reunión lunes");

    const queued = await tools.callTool("cal__create_event", { title: "Dentista" });
    expect(queued).toMatch(/Quedó en la cola de aprobación/);
    expect(queued).toContain("title: Dentista");
    expect(calendar.events).toEqual(["Reunión lunes"]);

    const [pending] = await createApprovalsStore(dir).list("pending");
    expect(pending).toMatchObject({ type: "connector_call", payload: { connector: "cal", tool: "create_event", args: { title: "Dentista" } } });
    await service.approve(pending!.id, { by: "Iván", expectedHash: pending!.payloadHash });
    const executed = await service.execute(pending!.id, "dashboard");
    expect(executed.result).toEqual({ externalId: "cal/create_event", text: "Creado: Dentista" });
    expect(calendar.events).toEqual(["Reunión lunes", "Dentista"]);
  });

  it("an approved call that times out goes out once and ends uncertain; an expired session still reconnects", async () => {
    let connections = 0;
    let expired = false;
    const calls: string[] = [];
    const session = () => ({
      listTools: async () => {
        if (expired) throw new Error("session not found");
        return [{ name: "create_event", inputSchema: {} }, { name: "refuse", inputSchema: {} }];
      },
      callTool: async (name: string) => {
        calls.push(name);
        if (name === "refuse") throw new McpError(ErrorCode.InvalidParams, "título inválido");
        throw new McpError(ErrorCode.RequestTimeout, "Request timed out");
      },
      close: async () => undefined,
    });
    const store = createConnectorStore({ storageDir: dir });
    const flaky = new ConnectorHub({
      store,
      credentials: { connectorToken: async () => undefined },
      queue: (input) => service.queueConnectorCall(input),
      connect: async () => {
        connections += 1;
        expired = false;
        return session();
      },
    });
    const payload = { connector: "cal", connectorName: "Calendario", tool: "create_event", args: {}, summary: "" };
    await expect(flaky.execute(payload)).rejects.toBeInstanceOf(UncertainResultError);
    expect(calls).toEqual(["create_event"]);

    await flaky.listTools();
    expired = true;
    const before = connections;
    await expect(flaky.execute({ ...payload, tool: "refuse" })).rejects.not.toBeInstanceOf(UncertainResultError);
    expect(connections).toBe(before + 1);
    expect(calls).toEqual(["create_event", "refuse"]);
  });

  it("a failed call does not cut another one in flight on the same connector", async () => {
    let finish = () => {};
    let closed = 0;
    const flaky = new ConnectorHub({
      store: createConnectorStore({ storageDir: dir }),
      credentials: { connectorToken: async () => undefined },
      queue: (input) => service.queueConnectorCall(input),
      connect: async () => {
        let cut = (_error: Error) => {};
        return {
          listTools: async () => [],
          callTool: async (name: string) => {
            if (name === "refuse") throw new McpError(ErrorCode.InvalidParams, "no");
            if (name === "hang") throw new McpError(ErrorCode.RequestTimeout, "timeout");
            await new Promise<void>((resolve, reject) => ((finish = resolve), (cut = reject)));
            return { text: "ok", isError: false };
          },
          close: async () => {
            closed += 1;
            cut(new Error("Connection closed"));
          },
        };
      },
    });
    const run = (tool: string) => flaky.execute({ connector: "cal", connectorName: "Calendario", tool, args: {}, summary: "" });
    const slow = run("slow");
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(run("refuse")).rejects.toThrow("no");
    await expect(run("hang")).rejects.toBeInstanceOf(UncertainResultError);
    expect(closed).toBe(0);
    finish();
    await expect(slow).resolves.toEqual({ text: "ok" });
    expect(closed).toBe(1);
  });

  it("applies per-tool decisions from Ajustes and re-checks them before running an approved call", async () => {
    const store = createConnectorStore({ storageDir: dir });
    await store.update("cal", { tools: { delete_all: "deny", create_event: "allow" } });
    const names = (await hub.listTools()).map((t) => t.name);
    expect(names).not.toContain("cal__delete_all");
    await expect(hub.callTool("cal__delete_all", {})).rejects.toThrow(/no está permitida/);
    expect(await hub.callTool("cal__create_event", { title: "Directo" })).toBe("Creado: Directo");

    await store.update("cal", { tools: { create_event: "approve" } });
    await hub.callTool("cal__create_event", { title: "Luego" });
    const [pending] = await createApprovalsStore(dir).list("pending");
    await service.approve(pending!.id, { by: "Iván", expectedHash: pending!.payloadHash });
    await store.update("cal", { tools: { create_event: "deny" } });
    await expect(service.execute(pending!.id, "dashboard")).rejects.toThrow(/ya no está permitida/);
    await store.update("cal", { enabled: false });
    expect(await hub.listTools()).toEqual([]);
    await expect(hub.callTool("cal__list_events", {})).rejects.toThrow(/apagado/);
  });

  it("raises remote tool errors and reports a server that is down without hiding own tools", async () => {
    await expect(hub.callTool("cal__broken", {})).rejects.toThrow(/Calendario no disponible/);
    const status = await hub.status();
    expect(status[0]).toMatchObject({ id: "cal", state: "ok" });
    expect(status[0]!.tools.find((t) => t.name === "create_event")).toMatchObject({ decision: "approve", defaultDecision: "approve", readOnly: false });

    await createCredentialsStore(dir, undefined).setConnectorToken("cal", "otro-token");
    await hub.forget("cal");
    expect((await withConnectors(own, hub).listTools()).map((t) => t.name)).toEqual(["plan_list"]);
    const [down] = await hub.status({ fresh: true });
    expect(down!.state).toBe("error");
    expect(down!.error).toBeTruthy();
  });
});

describe("connecting to a connector checks where its name points", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "hub-dns-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("refuses a public name that resolves to the own network before opening any connection", async () => {
    const looked: string[] = [];
    const connect = createStreamableHttpConnect({
      lookup: async (hostname) => {
        looked.push(hostname);
        return [{ address: "169.254.169.254", family: 4 }];
      },
    });
    await expect(connect("https://mcp.example.com/mcp", "tok")).rejects.toThrow(/no se puede usar como conector/);
    expect(looked).toEqual(["mcp.example.com"]);

    const store = createConnectorStore({ storageDir: dir });
    await store.create({ id: "rebind", name: "Rebind", url: "https://rebind.example.com/mcp" });
    const hub = new ConnectorHub({
      store,
      credentials: createCredentialsStore(dir, undefined),
      queue: async () => {
        throw new Error("no debería encolar");
      },
      connect: createStreamableHttpConnect({ lookup: async () => [{ address: "10.0.0.5", family: 4 }] }),
    });
    // El conector queda en error y las herramientas propias siguen.
    expect((await withConnectors(own, hub).listTools()).map((t) => t.name)).toEqual(["plan_list"]);
    const [status] = await hub.status({ fresh: true });
    expect(status).toMatchObject({ id: "rebind", state: "error" });
    expect(status!.error).toMatch(/dirección interna \(10\.0\.0\.5\)/);
    await hub.close();
  });
});

describe("connectorResultText", () => {
  it("keeps text, describes other content and falls back to structured content", () => {
    expect(connectorResultText({ content: [{ type: "text", text: "hola" }, { type: "image", data: "x", mimeType: "image/png" }] })).toBe("hola\n[image]");
    expect(connectorResultText({ content: [], structuredContent: { ok: true } })).toBe('{"ok":true}');
    expect(connectorResultText({})).toBe("(sin contenido)");
    expect(connectorResultText({ content: [{ type: "text", text: "x".repeat(25_000) }] })).toHaveLength(20_001);
  });
});
