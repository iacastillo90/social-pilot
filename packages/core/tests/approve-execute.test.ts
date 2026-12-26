import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ActionService,
  createApprovalsStore,
  createAuditLog,
  describeOutcome,
  EXECUTE_REQUEST_MAX_AGE_MS,
  FileQuotaStore,
  UncertainResultError,
  unreportedOutcomes,
  type DecisionOrigin,
  type NetworkPublisher,
} from "@social-pilot/core";

const telegram: DecisionOrigin = { channel: "telegram", ref: "555" };
const voice: DecisionOrigin = { channel: "voice", ref: "dev_1" };

describe("aprobar y ejecutar", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "approve-execute-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  /** Cada llamada es otro proceso: comparte solo los archivos. */
  function process(publish: NetworkPublisher["publish"] | undefined = undefined, owner = "api") {
    const approvalsStore = createApprovalsStore(dir);
    const auditLog = createAuditLog(dir);
    const quotaStore = new FileQuotaStore(dir, { facebook_post: 5, whatsapp_message: 5 }, "America/Santiago");
    const service = new ActionService({
      owner,
      approvalsStore,
      auditLog,
      quotaStore,
      resolveNetworkPublisher: async () => (publish ? { publish } : undefined),
    });
    return { service, approvalsStore, auditLog, quotaStore };
  }

  const draft = (p: ReturnType<typeof process>, text = "Hola") => p.service.draftPost({ text, visibility: "PUBLIC", network: "facebook" });

  it("dos canales a la vez: gana uno y sale un solo envío", async () => {
    const publish = vi.fn(async () => ({ externalId: "1" }));
    const api = process(publish);
    const other = process(publish);
    const action = await draft(api);
    const decisions = await Promise.allSettled([
      api.service.approve(action.id, { by: "Telegram", expectedHash: action.payloadHash, execute: telegram }),
      other.service.approve(action.id, { by: "Living", expectedHash: action.payloadHash, execute: voice }),
    ]);
    expect(decisions.filter((d) => d.status === "fulfilled")).toHaveLength(1);

    const settled = await Promise.all([api.service.executeRequested(action.id), other.service.executeRequested(action.id)]);
    expect(settled.some((a) => a.status === "executed")).toBe(true);
    expect((await api.service.executeRequested(action.id)).status).toBe("executed");
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("reinicio antes de empezar: la ejecuta el proceso nuevo, una vez", async () => {
    const publish = vi.fn(async () => ({ externalId: "1" }));
    const before = process(publish);
    const action = await draft(before);
    await before.service.approve(action.id, { by: "Iván", execute: telegram });

    const after = process(publish);
    expect(await after.service.recoverOwn()).toEqual([]);
    const requested = await after.service.listExecuteRequests();
    expect(requested.map((a) => a.id)).toEqual([action.id]);
    expect((await after.service.executeRequested(action.id)).status).toBe("executed");
    expect(await after.service.listExecuteRequests()).toEqual([]);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("reinicio con el envío en curso: queda incierta y no se repite", async () => {
    const publish = vi.fn(() => new Promise<never>(() => undefined)); // El proceso muere esperando.
    const before = process(publish);
    const action = await draft(before);
    await before.service.approve(action.id, { by: "Iván", execute: telegram });
    void before.service.executeRequested(action.id);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));

    const again = vi.fn(async () => ({ externalId: "2" }));
    // Otro proceso (el MCP) no la toca antes del plazo; la API, al volver, sí la reconoce.
    expect(await process(again, "mcp").service.recoverOwn()).toEqual([]);
    const after = process(again);
    expect((await after.service.recoverOwn()).map((a) => a.id)).toEqual([action.id]);
    const stored = await after.approvalsStore.get(action.id);
    expect(stored).toMatchObject({ status: "failed", uncertain: true });
    expect(stored?.executingBy).toBeUndefined();
    expect(await after.service.listExecuteRequests()).toEqual([]);
    await after.service.executeRequested(action.id);
    await expect(after.service.execute(action.id, "manual")).rejects.toThrow(/Only "approved"/);
    expect(again).not.toHaveBeenCalled();
    expect(describeOutcome(stored!)?.status).toBe("uncertain");
  });

  it("un resultado incierto se marca, conserva el cupo usado y no se reintenta", async () => {
    const publish = vi.fn(async (): Promise<never> => {
      throw new UncertainResultError("Resultado incierto: se cortó");
    });
    const p = process(publish);
    const action = await draft(p);
    await p.service.approve(action.id, { by: "Iván", execute: telegram });
    expect(await p.service.executeRequested(action.id)).toMatchObject({ status: "failed", uncertain: true });
    await p.service.executeRequested(action.id);
    expect(publish).toHaveBeenCalledTimes(1);
    expect((await p.quotaStore.status()).used.facebook_post).toBe(1);
  });

  it("un rechazo claro de la red queda fallida, sin duda, y devuelve el cupo", async () => {
    const p = process(async () => {
      throw new Error("Facebook API error (400): texto inválido");
    });
    const action = await draft(p);
    await p.service.approve(action.id, { by: "Iván", execute: telegram });
    const failed = await p.service.executeRequested(action.id);
    expect(failed.status).toBe("failed");
    expect(failed.uncertain).toBeUndefined();
    expect((await p.quotaStore.status()).used.facebook_post).toBe(0);
    expect(describeOutcome(failed)).toEqual({ status: "failed", text: "No se publicó en Facebook: Facebook API error (400): texto inválido." });
  });

  it("editar invalida la aprobación del texto anterior", async () => {
    const publish = vi.fn(async () => ({ externalId: "1" }));
    const p = process(publish);
    const action = await draft(p);
    const edited = await p.service.editPost(action.id, { text: "Otro", visibility: "PUBLIC" }, { by: "Iván", expectedHash: action.payloadHash });
    await expect(p.service.approve(action.id, { by: "Iván", expectedHash: action.payloadHash, execute: telegram })).rejects.toThrow(/hash does not match/);
    expect(await p.service.listExecuteRequests()).toEqual([]);
    await p.service.approve(action.id, { by: "Iván", expectedHash: edited.payloadHash, execute: telegram });
    // Ya aprobada no se puede cambiar por debajo.
    await expect(p.service.editPost(action.id, { text: "Tercero", visibility: "PUBLIC" }, { by: "Iván" })).rejects.toThrow(/not in "pending"/);
    await p.service.executeRequested(action.id);
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ text: "Otro" }));
  });

  it("las aprobadas de antes no se disparan al actualizar", async () => {
    const publish = vi.fn(async () => ({ externalId: "1" }));
    const p = process(publish);
    const old = await draft(p);
    await p.service.approve(old.id, { by: "Iván", expectedHash: old.payloadHash }); // Así quedaban antes.
    expect(await p.service.recoverOwn()).toEqual([]);
    expect(await p.service.listExecuteRequests()).toEqual([]);
    expect((await p.service.executeRequested(old.id)).status).toBe("approved");
    expect((await p.service.executeDue()).executed).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
  });

  it("WhatsApp no cambia: pedir ejecutar al aprobar no lo envía ni deja marcas", async () => {
    const publish = vi.fn(async () => ({ externalId: "wamid" }));
    const p = process(publish);
    const message = await p.service.draftMessage({ to: "56912345678", text: "Hola" });
    const approved = await p.service.approve(message.id, { by: "Iván", expectedHash: message.payloadHash, execute: telegram });
    expect(approved.status).toBe("approved");
    expect(approved).not.toHaveProperty("executeRequestedAt");
    expect(approved).not.toHaveProperty("requestedFrom");
    expect(await p.service.listExecuteRequests()).toEqual([]);
    expect((await p.service.executeRequested(message.id)).status).toBe("approved");
    expect(publish).not.toHaveBeenCalled();
    // Enviarlo desde el panel sigue igual.
    expect((await p.service.execute(message.id, "dashboard")).status).toBe("executed");
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("una hora programada manda sobre ejecutar ya", async () => {
    const p = process(async () => ({ externalId: "1" }));
    const action = await draft(p);
    await p.service.approve(action.id, { by: "Iván", execute: telegram, scheduledFor: new Date(Date.now() + 60_000).toISOString() });
    expect(await p.service.listExecuteRequests()).toEqual([]);
  });

  it("si la red no está conectada o el pedido es viejo, retira el pedido y sigue aprobada", async () => {
    const p = process();
    const action = await draft(p);
    await p.service.approve(action.id, { by: "Iván", execute: voice });
    const dropped = await p.service.executeRequested(action.id);
    expect(dropped.status).toBe("approved");
    expect(dropped.executeRequestedAt).toBeUndefined();
    expect(describeOutcome(dropped)?.text).toBe("Quedó aprobada, pero no salió en Facebook: falta conectarla en Ajustes.");

    const publish = vi.fn(async () => ({ externalId: "1" }));
    const connected = process(publish);
    expect(await connected.service.listExecuteRequests()).toEqual([]);
    const late = await draft(connected);
    await connected.service.approve(late.id, { by: "Iván", execute: voice });
    const stale = await connected.service.executeRequested(late.id, new Date(Date.now() + EXECUTE_REQUEST_MAX_AGE_MS + 1000));
    expect(stale.status).toBe("approved");
    expect(publish).not.toHaveBeenCalled();
    // La persona todavía puede ejecutarla a mano, y el motivo viejo no queda pegado.
    const executed = await connected.service.execute(late.id, "dashboard");
    expect(executed.status).toBe("executed");
    expect(executed.error).toBeUndefined();
  });

  it("cada canal ve solo sus resultados, una vez", async () => {
    const p = process(async () => ({ externalId: "1" }));
    const action = await draft(p);
    await p.service.approve(action.id, { by: "Iván", execute: voice });
    expect(unreportedOutcomes(await p.approvalsStore.list(), "voice")).toEqual([]);
    await p.service.executeRequested(action.id);
    expect(unreportedOutcomes(await p.approvalsStore.list(), "telegram")).toEqual([]);
    expect(unreportedOutcomes(await p.approvalsStore.list(), "voice").map((o) => o.outcome.text)).toEqual(["Listo: se publicó en Facebook."]);
    await p.approvalsStore.markOutcomeReported(action.id);
    expect(unreportedOutcomes(await p.approvalsStore.list(), "voice")).toEqual([]);
  });
});
