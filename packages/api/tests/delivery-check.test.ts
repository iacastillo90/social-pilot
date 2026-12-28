import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDeliveryCheck } from "@social-pilot/api";
import {
  ActionService,
  createApprovalsStore,
  createAuditLog,
  createLogger,
  describeOutcome,
  FileQuotaStore,
  Planner,
  unreportedOutcomes,
  type DecisionOrigin,
  type DeliveryCheck,
} from "@social-pilot/core";

const MINUTE = 60_000;

describe("en qué quedó un video que TikTok seguía procesando", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "delivery-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function uploaded(checkDelivery: (id: string) => Promise<DeliveryCheck>, origin: DecisionOrigin = { channel: "dashboard" }) {
    const approvalsStore = createApprovalsStore(dir);
    const auditLog = createAuditLog(dir);
    const publish = vi.fn(async () => ({ externalId: "pub-1" }));
    const quotaStore = new FileQuotaStore(dir, { tiktok_post: 1 }, "America/Santiago");
    const service = new ActionService({ approvalsStore, auditLog, quotaStore, resolveNetworkPublisher: async () => ({ publish, checkDelivery }) });
    const draft = await service.draftPost({ text: "Mi video", visibility: "PUBLIC", network: "tiktok", videoMediaId: "vid" });
    await service.approve(draft.id, { by: "Iván", execute: origin });
    const action = await service.executeRequested(draft.id);
    const at = (ms: number) => new Date(Date.parse(action.executedAt!) + ms);
    return { service, approvalsStore, auditLog, quotaStore, publish, action, at, get: async () => (await approvalsStore.get(action.id))! };
  }

  it("queda procesando y se confirma sola, sin volver a publicar", async () => {
    const answers: DeliveryCheck[] = [{ state: "processing" }, { state: "published" }];
    const check = vi.fn(async () => answers.shift()!);
    const t = await uploaded(check);
    expect(t.action).toMatchObject({ status: "executed", delivery: { state: "processing" } });
    expect(describeOutcome(t.action)?.text).toContain("todavía tiene que procesarlo");

    expect((await t.service.checkDeliveries(t.at(5_000))).settled).toEqual([]);
    expect(check).not.toHaveBeenCalled(); // Recién subido: espera un poco.
    await t.service.checkDeliveries(t.at(30_000));
    expect(check).toHaveBeenCalledWith("pub-1");
    const { settled } = await t.service.checkDeliveries(t.at(2 * MINUTE));
    expect(settled.map((a) => a.delivery?.state)).toEqual(["published"]);
    expect(describeOutcome(await t.get())?.text).toBe("Listo: se publicó en TikTok.");

    await t.service.checkDeliveries(t.at(60 * MINUTE));
    expect(check).toHaveBeenCalledTimes(2);
    expect(t.publish).toHaveBeenCalledTimes(1);
  });

  it("un rechazo la deja fallida, gasta el cupo y se vuelve a contar en Telegram", async () => {
    const t = await uploaded(async () => ({ state: "rejected", reason: "TikTok no acepta el formato del video" }), { channel: "telegram", ref: "555" });
    await t.approvalsStore.markOutcomeReported(t.action.id);
    expect(unreportedOutcomes(await t.approvalsStore.list(), "telegram")).toEqual([]);
    await t.service.checkDeliveries(t.at(MINUTE));

    expect(await t.get()).toMatchObject({ status: "failed", delivery: { state: "rejected" }, error: "TikTok no acepta el formato del video" });
    expect(unreportedOutcomes(await t.approvalsStore.list(), "telegram").map((o) => o.outcome.text)).toEqual([
      "No se publicó en TikTok: TikTok no acepta el formato del video.",
    ]);
    expect(await t.quotaStore.check("tiktok_post")).toBe(false);
    await expect(t.service.execute(t.action.id, "test")).rejects.toThrow('"failed"');
    expect(t.publish).toHaveBeenCalledTimes(1);
  });

  it("si la consulta falla no es un rechazo; a las 24 h queda sin confirmar", async () => {
    const check = vi.fn(async (): Promise<DeliveryCheck> => {
      throw new Error("TikTok API error (500)");
    });
    const t = await uploaded(check);
    const first = await t.service.checkDeliveries(t.at(MINUTE));
    expect(first.errors).toEqual([{ id: t.action.id, error: "TikTok API error (500)" }]);
    expect(await t.get()).toMatchObject({ status: "executed", delivery: { state: "processing" } });

    await t.service.checkDeliveries(t.at(25 * 60 * MINUTE));
    expect(await t.get()).toMatchObject({ status: "executed", delivery: { state: "unknown" } });
    expect(describeOutcome(await t.get())?.text).toContain("no confirmó");
  });

  it("avisa una vez en el panel y la voz, con el principio del texto", async () => {
    const t = await uploaded(async () => ({ state: "rejected", reason: "TikTok marcó la publicación como riesgosa" }));
    const planner = new Planner({ storageDir: dir, timeZone: "America/Santiago" });
    const run = createDeliveryCheck({
      service: { checkDeliveries: () => t.service.checkDeliveries(t.at(MINUTE)) },
      notify: planner.notifications.notify,
      logger: createLogger({ service: "test", level: "error", write: () => undefined }),
    });
    await run();
    await run();
    expect((await planner.notifications.list({})).map((n) => n.title)).toEqual(['TikTok no publicó el video "Mi video": TikTok marcó la publicación como riesgosa.']);
  });
});
