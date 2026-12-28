import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApprovalExecutor, type ApprovalExecutor } from "@social-pilot/api";
import { ActionService, createApprovalsStore, createAuditLog, createLogger, FileQuotaStore, type NetworkPublisher } from "@social-pilot/core";

describe("ejecutor de lo aprobado", () => {
  let dir: string;
  let executor: ApprovalExecutor | undefined;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "executor-"));
  });

  afterEach(async () => {
    await executor?.stop();
    await fs.rm(dir, { recursive: true, force: true });
  });

  function build(publish?: NetworkPublisher["publish"]) {
    const approvalsStore = createApprovalsStore(dir);
    const service = new ActionService({
      approvalsStore,
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, {}, "America/Santiago"),
      ...(publish ? { owner: "api", resolveNetworkPublisher: async () => ({ publish }) } : {}),
    });
    return { approvalsStore, service };
  }

  const logger = createLogger({ service: "test", level: "error", write: () => undefined });

  it("despierta en cuanto otro proceso, sin credenciales, aprueba", async () => {
    const publish = vi.fn(async () => ({ externalId: "1" }));
    const api = build(publish);
    executor = createApprovalExecutor({ ...api, logger });
    executor.start();

    const voice = build();
    const action = await voice.service.draftPost({ text: "Hola", visibility: "PUBLIC", network: "facebook" });
    await voice.service.approve(action.id, { by: "Living", execute: { channel: "voice", ref: "dev_1" } });
    const approvedAt = Date.now();
    await vi.waitFor(async () => expect((await voice.approvalsStore.get(action.id))?.status).toBe("executed"), { timeout: 5000, interval: 50 });
    expect(Date.now() - approvedAt).toBeLessThan(5000); // Muy por debajo del sondeo de 30 s.
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("pedidos simultáneos comparten la ejecución y una lenta no frena a otra", async () => {
    let release = () => {};
    const publish = vi.fn(async (payload: unknown) => {
      if ((payload as { text: string }).text === "lenta") await new Promise<void>((resolve) => (release = resolve));
      return { externalId: "1" };
    });
    const { approvalsStore, service } = build(publish);
    executor = createApprovalExecutor({ approvalsStore, service, logger });
    const approve = async (text: string) => {
      const action = await service.draftPost({ text, visibility: "PUBLIC", network: "facebook" });
      return service.approve(action.id, { by: "Iván", execute: { channel: "dashboard" } });
    };
    const slow = await approve("lenta");
    const pending = [executor.settle(slow.id), executor.settle(slow.id), executor.run()];
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    const quick = await approve("rápida");
    expect((await executor.settle(quick.id)).status).toBe("executed");

    // Apagar espera a la que está en curso.
    const stopping = executor.stop();
    release();
    await stopping;
    await Promise.all(pending);
    expect((await approvalsStore.get(slow.id))?.status).toBe("executed");
    expect(publish).toHaveBeenCalledTimes(2);
    await expect(executor.settle("otra")).rejects.toThrow("apagando");
  });
});

describe("acciones de conector: correo propio o hub", () => {
  it("el correo va al emisor propio y lo demás al hub", async () => {
    const { routeConnectorCall } = await import("../src/routes/context.js");
    const base = { connectorName: "x", tool: "t", args: {}, summary: "" };
    const email = async () => ({ text: "correo" });
    const hub = async () => ({ text: "hub" });
    await expect(routeConnectorCall({ ...base, connector: "email" }, email, hub)).resolves.toEqual({ text: "correo" });
    await expect(routeConnectorCall({ ...base, connector: "notion" }, email, hub)).resolves.toEqual({ text: "hub" });
    await expect(routeConnectorCall({ ...base, connector: "email" }, undefined, hub)).rejects.toThrow(/no está configurado/);
    await expect(routeConnectorCall({ ...base, connector: "notion" }, email, undefined)).rejects.toThrow(/no están disponibles/);
  });
});
