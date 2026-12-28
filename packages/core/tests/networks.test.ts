import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ActionService,
  computePayloadHash,
  createApprovalsStore,
  createAuditLog,
  FileQuotaStore,
  networkOf,
  assertImageSize,
  PostRuleError,
  QuotaExceededError,
  type MessagePayload,
  type NetworkPublisher,
  type StoredPostPayload,
} from "@social-pilot/core";

class FakeNetwork implements NetworkPublisher {
  calls: Array<StoredPostPayload | MessagePayload> = [];
  constructor(private readonly fail = false) {}
  async publish(payload: StoredPostPayload | MessagePayload) {
    this.calls.push(payload);
    if (this.fail) throw new Error("La red respondió 500");
    return { externalId: `ext-${this.calls.length}` };
  }
}

describe("otras redes en la cola de aprobación", () => {
  let dir: string;
  const networks: Record<string, FakeNetwork | undefined> = {};

  function makeService(limits: Partial<Record<string, number>> = {}) {
    const approvalsStore = createApprovalsStore(dir);
    const auditLog = createAuditLog(dir);
    const quotaStore = new FileQuotaStore(dir, limits, "America/Santiago");
    const service = new ActionService({
      approvalsStore,
      auditLog,
      quotaStore,
      resolveNetworkPublisher: async (network) => networks[network],
    });
    return { service, approvalsStore, auditLog, quotaStore };
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "networks-service-"));
    for (const key of Object.keys(networks)) delete networks[key];
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("deja el hash de LinkedIn igual que antes y guarda la red de las demás", async () => {
    const { service } = makeService();
    const linkedin = await service.draftPost({ text: "Hola", visibility: "PUBLIC", network: "linkedin" });
    expect(linkedin.payload).toEqual({ text: "Hola", visibility: "PUBLIC" });
    expect(linkedin.payloadHash).toBe(computePayloadHash({ text: "Hola", visibility: "PUBLIC" }));
    expect(networkOf(linkedin)).toBe("linkedin");

    const facebook = await service.draftPost({ text: "Hola", visibility: "PUBLIC", network: "facebook" });
    expect(facebook.payload).toMatchObject({ network: "facebook" });
    expect(networkOf(facebook)).toBe("facebook");
  });

  it("aplica las reglas de cada red", async () => {
    const { service } = makeService();
    await expect(service.draftPost({ text: "x", visibility: "PUBLIC", network: "instagram" })).rejects.toThrow(PostRuleError);
    await expect(service.draftPost({ text: "x", visibility: "PUBLIC", network: "tiktok" })).rejects.toThrow("video");
    await expect(
      service.draftPost({ text: "x", visibility: "PUBLIC", network: "tiktok", videoMediaId: "v", imageMediaId: "i" }),
    ).rejects.toThrow(PostRuleError);
    await expect(service.draftPost({ text: "x", visibility: "PUBLIC", network: "facebook", videoMediaId: "v" })).rejects.toThrow(
      PostRuleError,
    );
    await expect(service.draftPost({ text: "a".repeat(2201), visibility: "PUBLIC", network: "instagram", imageMediaId: "i" })).rejects.toThrow(
      "2200",
    );
    await expect(service.draftPost({ text: "x", visibility: "PUBLIC", network: "tiktok", videoMediaId: "v" })).resolves.toMatchObject({
      payload: { network: "tiktok", videoMediaId: "v" },
    });
  });

  it("Telegram admite 4096 caracteres, o 1024 si acompañan una foto", async () => {
    const { service } = makeService();
    const draft = (length: number, imageMediaId?: string) =>
      service.draftPost({ text: "a".repeat(length), visibility: "PUBLIC", network: "telegram", ...(imageMediaId ? { imageMediaId } : {}) });
    const action = await draft(4096);
    expect(networkOf(action)).toBe("telegram");
    await expect(draft(4097)).rejects.toThrow("4096");
    const photo = await draft(1024, "i");
    await expect(draft(1025, "i")).rejects.toThrow("1024");
    // La regla vale también al editar.
    await expect(
      service.editPost(photo.id, { text: "a".repeat(1025), visibility: "PUBLIC", imageMediaId: "i" }, { by: "Andres", expectedHash: photo.payloadHash }),
    ).rejects.toThrow("1024");
    await expect(service.draftPost({ text: "x", visibility: "PUBLIC", network: "telegram", videoMediaId: "v" })).rejects.toThrow(PostRuleError);
  });

  it("Bluesky cuenta 300 caracteres como se ven, y las imágenes pesadas se avisan antes", async () => {
    const { service } = makeService();
    const draft = (text: string) => service.draftPost({ text, visibility: "PUBLIC", network: "bluesky" });
    expect(networkOf(await draft("ñ".repeat(299) + "👨‍👩‍👧"))).toBe("bluesky");
    await expect(draft("a".repeat(301))).rejects.toThrow("300");
    await expect(draft("👨‍👩‍👧".repeat(200))).rejects.toThrow(PostRuleError); // 3600 bytes
    expect(() => assertImageSize("bluesky", 2_000_001)).toThrow("2 MB");
    expect(() => assertImageSize("telegram", 10 * 1024 * 1024 + 1)).toThrow("10 MB");
    expect(() => assertImageSize("linkedin", 20_000_000)).not.toThrow();
  });

  it("cada red tiene su propio cupo diario", async () => {
    const { service, auditLog } = makeService({ facebook_post: 1 });
    networks.facebook = new FakeNetwork();
    const first = await service.draftPost({ text: "uno", visibility: "PUBLIC", network: "facebook" });
    await service.approve(first.id, { by: "Iván", expectedHash: first.payloadHash });
    await service.execute(first.id, "test");

    await expect(service.draftPost({ text: "dos", visibility: "PUBLIC", network: "facebook" })).rejects.toBeInstanceOf(QuotaExceededError);
    // LinkedIn no se ve afectado por el cupo de Facebook.
    await expect(service.draftPost({ text: "dos", visibility: "PUBLIC" })).resolves.toMatchObject({ status: "pending" });
    expect((await auditLog.readAll()).some((e) => e.outcome === "executed" && e.detail?.includes("facebook:ext-1"))).toBe(true);
  });

  it("manda a la red correcta y devuelve el cupo si falla", async () => {
    const { service, approvalsStore, quotaStore } = makeService();
    networks.instagram = new FakeNetwork(true);
    const action = await service.draftPost({ text: "foto", visibility: "PUBLIC", network: "instagram", imageMediaId: "img" });
    await service.approve(action.id, { by: "Iván", expectedHash: action.payloadHash });
    await expect(service.execute(action.id, "test")).rejects.toThrow("500");
    expect(networks.instagram.calls).toEqual([{ text: "foto", visibility: "PUBLIC", network: "instagram", imageMediaId: "img" }]);
    expect((await approvalsStore.get(action.id))?.status).toBe("failed");
    expect((await quotaStore.status()).used.instagram_post).toBe(0);
  });

  it("sin la red conectada no ejecuta y la acción sigue aprobada", async () => {
    const { service, approvalsStore } = makeService();
    const action = await service.draftPost({ text: "x", visibility: "PUBLIC", network: "facebook" });
    await service.approve(action.id, { by: "Iván", expectedHash: action.payloadHash });
    await expect(service.execute(action.id, "test")).rejects.toThrow("No adapter configured for facebook");
    expect((await approvalsStore.get(action.id))?.status).toBe("approved");
  });

  it("la edición conserva la red y el video", async () => {
    const { service } = makeService();
    const action = await service.draftPost({ text: "uno", visibility: "PUBLIC", network: "tiktok", videoMediaId: "v1" });
    const edited = await service.editPost(action.id, { text: "dos", visibility: "PUBLIC" }, { by: "Iván", expectedHash: action.payloadHash });
    expect(edited.payload).toEqual({ text: "dos", visibility: "PUBLIC", network: "tiktok", videoMediaId: "v1" });
  });

  it("los mensajes de WhatsApp esperan aprobación y se envían con su cupo", async () => {
    const { service, quotaStore } = makeService({ whatsapp_message: 1 });
    networks.whatsapp = new FakeNetwork();
    await expect(service.draftMessage({ to: "123", text: "hola" })).rejects.toThrow("formato internacional");
    await expect(service.draftMessage({ to: "+56 9 1234 5678", text: "  " })).rejects.toThrow(PostRuleError);

    const message = await service.draftMessage({ to: "+56 9 1234 5678", text: " Hola " });
    expect(message).toMatchObject({ type: "send_message", payload: { network: "whatsapp", to: "56912345678", text: "Hola" } });
    expect(networkOf(message)).toBe("whatsapp");
    await expect(service.execute(message.id, "test")).rejects.toThrow("approve");
    await service.approve(message.id, { by: "Iván", expectedHash: message.payloadHash });
    await service.execute(message.id, "test");
    expect(networks.whatsapp.calls).toHaveLength(1);
    expect((await quotaStore.status()).used.whatsapp_message).toBe(1);
    await expect(service.draftMessage({ to: "56912345678", text: "otra" })).rejects.toBeInstanceOf(QuotaExceededError);
  });

  it("un mensaje con plantilla guarda la plantilla y una vista previa para aprobar", async () => {
    const { service } = makeService({ whatsapp_message: 5 });
    const template = { name: "seguimiento_pedido", language: "es_AR", params: [" Ana ", "martes"] };
    const message = await service.draftMessage({ to: "56912345678", template });
    expect(message.payload).toEqual({
      network: "whatsapp",
      to: "56912345678",
      text: "Plantilla seguimiento_pedido (es_AR): Ana · martes",
      template: { name: "seguimiento_pedido", language: "es_AR", params: ["Ana", "martes"] },
    });

    await expect(service.draftMessage({ to: "56912345678", text: "hola", template })).rejects.toThrow("no los dos");
    await expect(service.draftMessage({ to: "56912345678", template: { ...template, name: "Seguimiento" } })).rejects.toThrow("minúsculas");
    await expect(service.draftMessage({ to: "56912345678", template: { ...template, language: "español" } })).rejects.toThrow("idioma");
    await expect(service.draftMessage({ to: "56912345678", template: { ...template, params: ["dos\nlíneas"] } })).rejects.toThrow(
      "saltos de línea",
    );
    await expect(service.draftMessage({ to: "56912345678", template: { ...template, params: [" "] } })).rejects.toBeInstanceOf(PostRuleError);
  });
});
