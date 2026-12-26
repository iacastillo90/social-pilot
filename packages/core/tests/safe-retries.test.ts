import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ActionService,
  createApprovalsStore,
  createAuditLog,
  FileQuotaStore,
  NotSentError,
  UncertainResultError,
  type ConnectorCallPayload,
} from "../src/index.js";

describe("reintentos solo cuando seguro no salió", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "sp-retries-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function approvedCall(run: (payload: ConnectorCallPayload) => Promise<{ text: string }>) {
    const auditLog = createAuditLog(dir);
    const service = new ActionService({
      approvalsStore: createApprovalsStore(dir),
      auditLog,
      quotaStore: new FileQuotaStore(dir, {}, "America/Santiago"),
      executeConnectorCall: run,
      retryDelaysMs: [1, 1],
    });
    const action = await service.queueConnectorCall({ connector: "email", connectorName: "Correo", tool: "email_send", args: { to: ["a@example.com"] } });
    await service.approve(action.id, { by: "Iván", expectedHash: action.payloadHash });
    return { service, auditLog, id: action.id };
  }

  it("una falla pasajera se reintenta y sale una sola vez", async () => {
    let calls = 0;
    const { service, auditLog, id } = await approvedCall(async () => {
      calls += 1;
      if (calls < 3) throw new NotSentError("conexión rechazada", true);
      return { text: "Enviado" };
    });
    expect((await service.execute(id, "test")).status).toBe("executed");
    expect(calls).toBe(3);
    expect((await auditLog.readAll()).map((e) => e.outcome)).toEqual(["pending", "approved", "executing", "retry", "retry", "executed"]);
  });

  it("se rinde después de los reintentos y queda fallida, no incierta", async () => {
    let calls = 0;
    const { service, id } = await approvedCall(async () => {
      calls += 1;
      throw new NotSentError("conexión rechazada", true);
    });
    await expect(service.execute(id, "test")).rejects.toThrow(/rechazada/);
    expect(calls).toBe(3);
    const action = await createApprovalsStore(dir).get(id);
    expect(action?.status).toBe("failed");
    expect(action?.uncertain).toBeUndefined();
  });

  it("no reintenta lo que pudo haber salido ni una falla que no es pasajera", async () => {
    for (const error of [new UncertainResultError("se cortó a mitad"), new NotSentError("credenciales malas", false), new Error("500")]) {
      await fs.rm(dir, { recursive: true, force: true });
      await fs.mkdir(dir, { recursive: true });
      let calls = 0;
      const { service, id } = await approvedCall(async () => {
        calls += 1;
        throw error;
      });
      await expect(service.execute(id, "test")).rejects.toThrow();
      expect(calls).toBe(1);
    }
  });
});
