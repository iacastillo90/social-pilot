import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { ActionService, createApprovalsStore, createAuditLog, createConnectorStore, createCredentialsStore, FileQuotaStore } from "@social-pilot/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startMcpHttpServer, type RunningMcpHttpServer } from "../../mcp-server/src/http.js";
import { WhatsAppWebBridge } from "../../mcp-server/src/whatsapp-web/bridge.js";
import { createWhatsAppWebServer } from "../../mcp-server/src/whatsapp-web/server.js";
import { ConnectorHub } from "../src/index.js";

describe("enviar por WhatsApp Web desde el asistente (pestaña simulada)", () => {
  let dir: string;
  let bridge: WhatsAppWebBridge;
  let running: RunningMcpHttpServer;
  let hub: ConnectorHub;
  let service: ActionService;
  const ready = { tab: 1, state: "ready" } as const;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "wa-web-"));
    bridge = new WhatsAppWebBridge({ pollWaitMs: 1000, sendTimeoutMs: 2000 });
    running = await startMcpHttpServer(undefined, { port: 0, createServer: () => createWhatsAppWebServer(bridge) });
    const store = createConnectorStore({ storageDir: dir });
    await store.create({ id: "wa", name: "WhatsApp Web", url: `http://127.0.0.1:${running.port}/mcp` });
    // Aunque en Ajustes quede como "La usa sola".
    await store.update("wa", { tools: { whatsapp_web_send: "allow" } });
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
    await running.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function approveAndSend(outcome: "sent" | "uncertain") {
    const page = bridge.poll(ready);
    expect(await hub.callTool("wa__whatsapp_web_send", { to: "56912345678", text: "Hola" })).toMatch(/cola de aprobación \(acción /);
    const store = createApprovalsStore(dir);
    const [action] = await store.list("pending");
    await service.approve(action!.id, { by: "Andres", expectedHash: action!.payloadHash });
    const run = service.execute(action!.id, "dashboard").catch((e: Error) => e);
    const job = await page;
    expect(job).toMatchObject({ to: "56912345678", text: "Hola" });
    bridge.begin(job!.id);
    bridge.finish(job!.id, outcome);
    await run;
    return store.get(action!.id);
  }

  it("espera el sí de la persona aunque esté permitida, y recién entonces envía", async () => {
    expect(await approveAndSend("sent")).toMatchObject({ status: "executed" });
  });

  it("si no se sabe si salió, la acción queda incierta y no fallida a secas", async () => {
    expect(await approveAndSend("uncertain")).toMatchObject({ status: "failed", uncertain: true, error: expect.stringContaining("No sé si salió") });
  });
});
