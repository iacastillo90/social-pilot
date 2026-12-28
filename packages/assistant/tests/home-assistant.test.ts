import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ActionService, createApprovalsStore, createAuditLog, createConnectorStore, createCredentialsStore, FileQuotaStore } from "@social-pilot/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { ConnectorHub, sensitiveHomeTarget, toolTrust, withConnectors, type ToolProvider } from "../src/index.js";

type Entity = { id: string; name: string; state: string };

/**
 * Home Assistant falso por MCP, con las herramientas de intención de su servidor
 * MCP (HassTurnOn, HassTurnOff, GetLiveContext): luz, enchufe, sensor y cerradura.
 * Simulado: no hay ninguna casa del otro lado.
 */
async function startFakeHome() {
  const entities: Entity[] = [
    { id: "light.living", name: "Luz del living", state: "off" },
    { id: "switch.enchufe_cafetera", name: "Enchufe de la cafetera", state: "off" },
    { id: "sensor.temperatura", name: "Temperatura", state: "21.5" },
    { id: "lock.puerta_principal", name: "Cerradura de la puerta", state: "locked" },
  ];
  const find = (args: { name?: string | undefined; entity_id?: string | undefined }) => entities.find((e) => e.id === args.entity_id || e.name.toLowerCase() === args.name?.toLowerCase());
  const target = { name: z.string().optional(), entity_id: z.string().optional(), domain: z.string().optional() };
  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const server = new McpServer({ name: "fake-home-assistant", version: "1.0.0" });
    server.registerTool("GetLiveContext", { description: "Estado de la casa", inputSchema: {}, annotations: { readOnlyHint: true } }, async () => ({
      content: [{ type: "text", text: entities.map((e) => `${e.name}: ${e.state}`).join("\n") }],
    }));
    for (const [tool, on] of [
      ["HassTurnOn", true],
      ["HassTurnOff", false],
    ] as const) {
      server.registerTool(tool, { description: on ? "Prende o abre" : "Apaga o cierra", inputSchema: target }, async (args) => {
        const entity = find(args);
        if (!entity) return { content: [{ type: "text", text: "No encuentro eso" }], isError: true };
        entity.state = entity.id.startsWith("lock.") ? (on ? "unlocked" : "locked") : on ? "on" : "off";
        return { content: [{ type: "text", text: `${entity.name}: ${entity.state}` }] };
      });
    }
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
  const state = (id: string) => entities.find((e) => e.id === id)!.state;
  return { url: `http://127.0.0.1:${port}/mcp`, state, close: () => new Promise<void>((resolve) => httpServer.close(() => resolve())) };
}

const own: ToolProvider = { listTools: async () => [], callTool: async (name) => `propia:${name}` };

describe("Home Assistant por MCP (simulado)", () => {
  let dir: string;
  let home: Awaited<ReturnType<typeof startFakeHome>>;
  let hub: ConnectorHub;
  let service: ActionService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "home-mcp-"));
    home = await startFakeHome();
    const store = createConnectorStore({ storageDir: dir });
    await store.create({ id: "casa", name: "Casa", url: home.url });
    // Como haría la persona en Ajustes: prender y apagar, directo.
    await store.update("casa", { tools: { HassTurnOn: "allow", HassTurnOff: "allow" } });
    hub = new ConnectorHub({ store, credentials: createCredentialsStore(dir, undefined), queue: (input) => service.queueConnectorCall(input), timeoutMs: 5000 });
    service = new ActionService({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, {}, "America/Santiago"),
      executeConnectorCall: (payload) => hub.execute(payload),
    });
  });

  afterEach(async () => {
    await hub.close();
    await home.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("las luces y el enchufe van directo; el estado de la casa es contenido externo", async () => {
    const tools = withConnectors(own, hub);
    expect(await tools.callTool("casa__HassTurnOn", { name: "Luz del living" })).toContain("on");
    expect(await tools.callTool("casa__HassTurnOn", { entity_id: "switch.enchufe_cafetera" })).toContain("on");
    expect(home.state("light.living")).toBe("on");
    const context = (await tools.listTools()).find((t) => t.name === "casa__GetLiveContext")!;
    expect(toolTrust(context)).toEqual({ untrustedOutput: true, readOnly: true });
    expect(await tools.callTool("casa__GetLiveContext", {})).toContain("Temperatura: 21.5");
  });

  it("la cerradura siempre pide aprobación, se la nombre como se la nombre", async () => {
    const tools = withConnectors(own, hub);
    for (const args of [{ entity_id: "lock.puerta_principal" }, { name: "Cerradura de la puerta" }, { name: "x", domain: "lock" }]) {
      expect(await tools.callTool("casa__HassTurnOn", args)).toMatch(/cola de aprobación/);
    }
    expect(home.state("lock.puerta_principal")).toBe("locked");
    const pending = await createApprovalsStore(dir).list("pending");
    expect(pending).toHaveLength(3);
    await service.approve(pending[0]!.id, { by: "Iván", expectedHash: pending[0]!.payloadHash });
    await service.execute(pending[0]!.id, "dashboard");
    expect(home.state("lock.puerta_principal")).toBe("unlocked");
  });
});

describe("qué cuenta como sensible en la casa", () => {
  it("cerraduras, alarmas, portones y válvulas, por dominio, entidad o nombre", () => {
    expect(sensitiveHomeTarget({ domain: "alarm_control_panel" })).toBeTruthy();
    expect(sensitiveHomeTarget({ entity_id: ["light.a", "cover.porton"] })).toBe("cover.porton");
    expect(sensitiveHomeTarget({ name: "Portón del garaje" })).toBeTruthy();
    expect(sensitiveHomeTarget({ domain: "homeassistant", service: "turn_on", target: { entity_id: "lock.puerta" } })).toBe("lock.puerta");
    expect(sensitiveHomeTarget({ entity_id: "light.a, lock.puerta" })).toBe("lock.puerta");
    expect(sensitiveHomeTarget({ service: "lock.unlock", data: {} })).toBe("lock.unlock");
    expect(sensitiveHomeTarget({ actions: [{ action: "light.turn_on" }, { action: "cover.open_cover" }] })).toBe("cover.open_cover");
    expect(sensitiveHomeTarget({ service: "light.turn_on", target: { entity_id: ["light.a", "light.b"] }, data: { brightness: 50 } })).toBeUndefined();
    expect(sensitiveHomeTarget({ area: "Puerta de atrás" })).toBeTruthy();
    expect(sensitiveHomeTarget({ name: "Luz de la cocina", domain: "light" })).toBeUndefined();
    expect(sensitiveHomeTarget({})).toBeUndefined();
  });
});
