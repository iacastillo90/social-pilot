import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ActionService,
  canonicalJson,
  computePayloadHash,
  createApprovalsStore,
  createAuditLog,
  createDraftLog,
  FileQuotaStore,
  QuotaExceededError,
  type PostPayload,
  type PostPublisher,
} from "@social-pilot/core";

class RecordingPublisher implements PostPublisher {
  calls: PostPayload[] = [];
  constructor(private readonly behavior: "ok" | "fail" = "ok", private readonly delayMs = 0) {}
  async publishPost(input: PostPayload): Promise<{ postUrn: string }> {
    this.calls.push(input);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.behavior === "fail") throw new Error("LinkedIn API error (500): boom");
    return { postUrn: `urn:li:share:test-${this.calls.length}` };
  }
}

describe("canonical payload hash", () => {
  it("ignores key order at every depth", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } })).toBe(
      '{"a":{"c":[3,{"e":5,"f":4}],"d":2},"b":1}',
    );
    expect(computePayloadHash({ visibility: "PUBLIC", text: "x" })).toBe(
      computePayloadHash({ text: "x", visibility: "PUBLIC" }),
    );
  });
});

describe("ActionService", () => {
  let dir: string;
  const limits = { publish_post: 2, message_reply: 1, profile_update: 1 };

  function makeService(publisher?: PostPublisher) {
    const approvalsStore = createApprovalsStore(dir);
    const auditLog = createAuditLog(dir);
    const quotaStore = new FileQuotaStore(dir, limits, "America/Santiago");
    const draftLog = createDraftLog(dir);
    const service = new ActionService({ approvalsStore, auditLog, quotaStore, draftLog, publisher });
    return { service, approvalsStore, auditLog, quotaStore, draftLog };
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "service-test-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("records who decided as a structured actor in the audit log", async () => {
    const { service, auditLog } = makeService();
    const a = await service.draftPost({ text: "uno", visibility: "PUBLIC" });
    const b = await service.draftPost({ text: "dos", visibility: "PUBLIC" });
    await service.approve(a.id, { by: "Iván (dashboard)", expectedHash: a.payloadHash });
    await service.reject(b.id, { by: "Iván (dashboard)", expectedHash: b.payloadHash });
    const decisions = (await auditLog.readAll()).filter((e) => e.outcome === "approved" || e.outcome === "rejected");
    expect(decisions.map((e) => e.actor)).toEqual(["Iván (dashboard)", "Iván (dashboard)"]);
  });

  it("edits a pending post only, re-hashing it and auditing who edited", async () => {
    const { service, auditLog, approvalsStore } = makeService();
    const a = await service.draftPost({ text: "uno", visibility: "PUBLIC" });
    const edited = await service.editPost(a.id, { text: "uno, corregido", visibility: "PUBLIC" }, { by: "Iván", expectedHash: a.payloadHash });
    expect(edited.status).toBe("pending");
    expect(edited.payloadHash).toBe(computePayloadHash({ text: "uno, corregido", visibility: "PUBLIC" }));
    expect((await auditLog.readAll()).at(-1)).toMatchObject({ outcome: "edited", actor: "Iván" });
    await expect(
      service.editPost(a.id, { text: "otra", visibility: "PUBLIC" }, { by: "Iván", expectedHash: a.payloadHash }),
    ).rejects.toThrow(/hash does not match/);
    await service.approve(a.id, { by: "Iván", expectedHash: edited.payloadHash });
    await expect(approvalsStore.edit(a.id, { text: "x", visibility: "PUBLIC" })).rejects.toThrow(/not in "pending"/);
  });

  it("keeps the image reference in the payload and hands it to the publisher", async () => {
    const publisher = new RecordingPublisher();
    const { service } = makeService(publisher);
    const a = await service.draftPost({ text: "con imagen", visibility: "PUBLIC", imageMediaId: "media-1" });
    expect(a.payload).toMatchObject({ text: "con imagen", visibility: "PUBLIC", imageMediaId: "media-1" });
    expect(a.payloadHash).toBe(computePayloadHash({ text: "con imagen", visibility: "PUBLIC", imageMediaId: "media-1" }));

    const edited = await service.editPost(
      a.id,
      { text: "con imagen", visibility: "PUBLIC", imageMediaId: null },
      { by: "Iván", expectedHash: a.payloadHash },
    );
    expect((edited.payload as { imageMediaId?: string }).imageMediaId).toBeUndefined();
    expect(edited.payloadHash).toBe(computePayloadHash({ text: "con imagen", visibility: "PUBLIC" }));

    const withImage = await service.editPost(
      a.id,
      { text: "con imagen", visibility: "PUBLIC", imageMediaId: "media-2" },
      { by: "Iván", expectedHash: edited.payloadHash },
    );
    await service.approve(a.id, { by: "Iván", expectedHash: withImage.payloadHash });
    await service.execute(a.id, "test");
    expect(publisher.calls.at(-1)).toMatchObject({ imageMediaId: "media-2" });
  });

  it("schedules an approval: needs a future time, extends validity, and publishes only when due", async () => {
    const publisher = new RecordingPublisher();
    const { service, approvalsStore } = makeService(publisher);
    const a = await service.draftPost({ text: "programada", visibility: "PUBLIC" });
    const b = await service.draftPost({ text: "sin hora", visibility: "PUBLIC" });

    await expect(
      service.approve(a.id, { by: "Iván", expectedHash: a.payloadHash, scheduledFor: new Date(Date.now() - 1000).toISOString() }),
    ).rejects.toThrow(/future/);

    const at = new Date(Date.now() + 3 * 864e5);
    const approved = await service.approve(a.id, { by: "Iván", expectedHash: a.payloadHash, scheduledFor: at.toISOString() });
    expect(approved.scheduledFor).toBe(at.toISOString());
    expect(new Date(approved.expiresAt).getTime()).toBe(at.getTime() + 60 * 60 * 1000);
    await service.approve(b.id, { by: "Iván", expectedHash: b.payloadHash });

    expect((await service.executeDue(new Date())).executed).toEqual([]);
    const later = await service.executeDue(new Date(at.getTime() + 1000));
    expect(later.executed).toEqual([a.id]);
    expect(publisher.calls.map((c) => c.text)).toEqual(["programada"]);
    expect((await approvalsStore.get(b.id))?.status).toBe("approved");
  });

  it("does not publish scheduled posts without LinkedIn, and can unschedule", async () => {
    const { service, approvalsStore } = makeService();
    const a = await service.draftPost({ text: "x", visibility: "PUBLIC" });
    const at = new Date(Date.now() + 60_000);
    await service.approve(a.id, { by: "Iván", expectedHash: a.payloadHash, scheduledFor: at.toISOString() });
    expect(await service.executeDue(new Date(at.getTime() + 1000))).toEqual({ executed: [], failed: [] });
    const un = await approvalsStore.unschedule(a.id);
    expect(un.scheduledFor).toBeUndefined();
    expect(un.status).toBe("approved");
    await expect(approvalsStore.unschedule(a.id)).rejects.toThrow(/not scheduled/);
  });

  it("keeps the current profile text for comparison when given", async () => {
    const { service, draftLog } = makeService();
    await service.draftProfileUpdate({ section: "headline", proposedText: "Nuevo", currentText: "Viejo" });
    expect((await draftLog.list("profile_update"))[0]).toMatchObject({ proposedText: "Nuevo", currentText: "Viejo" });
  });

  it("writes message reply drafts in Spanish, without English boilerplate", async () => {
    const { service } = makeService();
    const warm = await service.draftMessageReply({ threadId: "t", message: "Nos vemos el jueves.", tone: "warm" });
    expect(warm.draft).toBe("¡Hola!\n\nNos vemos el jueves.\n\nSaludos,");
    expect(warm.draft).not.toMatch(/Hi there|Best regards|Hello/);
  });

  it("keeps the received message and contact name as context for a reply", async () => {
    const { service, draftLog } = makeService();
    await service.draftMessageReply({ threadId: "t", message: "El jueves me sirve.", receivedMessage: "¿Nos juntamos el jueves?", contactName: "Camila" });
    expect((await draftLog.list("message_reply"))[0]).toMatchObject({ receivedMessage: "¿Nos juntamos el jueves?", contactName: "Camila" });
  });

  it("calls LinkedIn before marking executed, then consumes quota and audits in order", async () => {
    const publisher = new RecordingPublisher();
    const { service, auditLog, quotaStore } = makeService(publisher);

    const action = await service.draftPost({ text: "Hola", visibility: "PUBLIC" });
    await service.approve(action.id, { by: "tester", expectedHash: action.payloadHash });
    const executed = await service.execute(action.id, "test");

    expect(publisher.calls).toHaveLength(1);
    expect(executed.status).toBe("executed");
    expect(executed.result).toEqual({ postUrn: "urn:li:share:test-1" });
    expect((await quotaStore.status()).used.publish_post).toBe(1);
    const outcomes = (await auditLog.readAll()).filter((e) => e.actionId === action.id).map((e) => e.outcome);
    expect(outcomes).toEqual(["pending", "approved", "executing", "executed"]);
  });

  it("marks the action failed, returns the quota and never audits executed when LinkedIn fails", async () => {
    const { service, auditLog, quotaStore, approvalsStore } = makeService(new RecordingPublisher("fail"));

    const action = await service.draftPost({ text: "Hola", visibility: "PUBLIC" });
    await service.approve(action.id, { by: "tester" });

    await expect(service.execute(action.id, "test")).rejects.toThrow("boom");

    expect((await approvalsStore.get(action.id))?.status).toBe("failed");
    expect((await quotaStore.status()).used.publish_post).toBe(0);
    const outcomes = (await auditLog.readAll()).map((e) => e.outcome);
    expect(outcomes).toContain("error");
    expect(outcomes).not.toContain("executed");
  });

  it("refuses to execute when the stored payload no longer matches the approved hash", async () => {
    const publisher = new RecordingPublisher();
    const { service } = makeService(publisher);

    const action = await service.draftPost({ text: "Original", visibility: "PUBLIC" });
    await service.approve(action.id, { by: "tester" });

    const file = path.join(dir, "actions.json");
    const actions = JSON.parse(await fs.readFile(file, "utf-8"));
    actions[0].payload.text = "Tampered";
    await fs.writeFile(file, JSON.stringify(actions));

    await expect(service.execute(action.id, "test")).rejects.toThrow("payload hash does not match");
    expect(publisher.calls).toHaveLength(0);
  });

  it("rejects an approval when the reviewed hash differs", async () => {
    const { service } = makeService();
    const action = await service.draftPost({ text: "Hola", visibility: "PUBLIC" });
    await expect(service.approve(action.id, { by: "tester", expectedHash: "deadbeef" })).rejects.toThrow(
      "payload hash does not match what was reviewed",
    );
  });

  it("publishes only once when two executions race", async () => {
    const publisher = new RecordingPublisher("ok", 30);
    const a = makeService(publisher);
    const b = makeService(publisher);

    const action = await a.service.draftPost({ text: "Race", visibility: "PUBLIC" });
    await a.service.approve(action.id, { by: "tester" });

    const results = await Promise.allSettled([a.service.execute(action.id, "a"), b.service.execute(action.id, "b")]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(publisher.calls).toHaveLength(1);
  });

  it("blocks draft_post when the daily quota is used up, without creating an action", async () => {
    const { service, quotaStore, approvalsStore, auditLog } = makeService(new RecordingPublisher());
    await quotaStore.consume("publish_post");
    await quotaStore.consume("publish_post");

    await expect(service.draftPost({ text: "Hola", visibility: "PUBLIC" })).rejects.toBeInstanceOf(QuotaExceededError);
    expect(await approvalsStore.list()).toHaveLength(0);
    expect((await auditLog.readAll()).map((e) => e.outcome)).toEqual(["blocked_quota"]);
  });

  it("consumes quota for message and profile drafts and records them for the dashboard", async () => {
    const { service, draftLog } = makeService();

    await service.draftMessageReply({ threadId: "t1", message: "Gracias", tone: "warm" });
    await expect(service.draftMessageReply({ threadId: "t2", message: "Otra" })).rejects.toBeInstanceOf(
      QuotaExceededError,
    );
    await service.draftProfileUpdate({ section: "headline", proposedText: "Ingeniero" });

    const drafts = await draftLog.list();
    expect(drafts.map((d) => d.kind)).toEqual(["message_reply", "profile_update"]);
  });

  it("does not execute without an adapter and leaves the action approved", async () => {
    const { service, approvalsStore } = makeService();
    const action = await service.draftPost({ text: "Hola", visibility: "PUBLIC" });
    await service.approve(action.id, { by: "tester" });

    await expect(service.execute(action.id, "test")).rejects.toThrow("No adapter configured");
    expect((await approvalsStore.get(action.id))?.status).toBe("approved");
  });
});
