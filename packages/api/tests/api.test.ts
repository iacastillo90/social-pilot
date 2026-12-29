/* eslint-disable @typescript-eslint/no-explicit-any -- respuestas JSON en tests */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FakeAdapter } from "@social-pilot/adapters";
import { createApprovalsStore, createAuditLog, createDraftLog, FileQuotaStore } from "@social-pilot/core";

import { createApiServer } from "@social-pilot/api";

const json = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

describe("dashboard API", () => {
  let dir: string;
  let base: string;
  let close: () => Promise<void>;
  let adapter: FakeAdapter;

  async function start(authToken?: string) {
    adapter = new FakeAdapter();
    const server = createApiServer({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, { publish_post: 5, message_reply: 5, profile_update: 5 }, "America/Santiago"),
      draftLog: createDraftLog(dir),
      publisher: adapter,
      authToken,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    close = () => new Promise((resolve) => server.close(() => resolve()));
  }

  const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "api-test-"));
  });

  afterEach(async () => {
    await close?.();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("runs the full human-in-the-loop flow: draft → approve with hash → execute", async () => {
    await start();

    const created = await json(post(`${base}/posts`, { text: "Hola LinkedIn", visibility: "PUBLIC" }));
    expect(created.status).toBe("pending");

    const executeEarly = await post(`${base}/actions/${created.id}/execute`, {});
    expect(executeEarly.status).toBe(409);
    expect(adapter.calls).toHaveLength(0);

    const approved = await post(`${base}/actions/${created.id}/approve`, { payloadHash: created.payloadHash, reviewer: "ivan" });
    expect(approved.status).toBe(200);
    expect((await json(approved)).approvedBy).toBe("ivan (dashboard)");

    const executed = await json(post(`${base}/actions/${created.id}/execute`, {}));
    expect(executed.status).toBe("executed");
    expect(executed.result).toEqual({ postUrn: "urn:li:share:fake-1" });
    expect(adapter.calls).toHaveLength(1);

    const audit = await json(fetch(`${base}/audit`));
    expect(audit.events.map((e: { outcome: string }) => e.outcome)).toEqual(["executed", "executing", "approved", "pending"]);

    const quota = await json(fetch(`${base}/quota`));
    expect(quota.used.publish_post).toBe(1);
  });

  it("refuses an approval whose hash does not match what was shown", async () => {
    await start();
    const created = await json(post(`${base}/posts`, { text: "Hola", visibility: "PUBLIC" }));

    const res = await post(`${base}/actions/${created.id}/approve`, { payloadHash: "0".repeat(64) });
    expect(res.status).toBe(409);
    const action = await json(fetch(`${base}/actions/${created.id}`));
    expect(action.status).toBe("pending");
  });

  it("lets the human edit a pending post: new hash, still pending, old hash no longer approves", async () => {
    await start();
    const created = await json(post(`${base}/posts`, { text: "Borrador con eror", visibility: "PUBLIC" }));
    const put = (body: unknown) =>
      fetch(`${base}/actions/${created.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

    const edited = await put({ payloadHash: created.payloadHash, reviewer: "ivan", text: "Borrador sin error", visibility: "CONNECTIONS" });
    expect(edited.status).toBe(200);
    const body = await json(edited);
    expect(body.status).toBe("pending");
    expect(body.payload).toEqual({ text: "Borrador sin error", visibility: "CONNECTIONS" });
    expect(body.payloadHash).not.toBe(created.payloadHash);
    expect(body.editedBy).toBe("ivan (dashboard)");

    const stale = await post(`${base}/actions/${created.id}/approve`, { payloadHash: created.payloadHash });
    expect(stale.status).toBe(409);
    const ok = await post(`${base}/actions/${created.id}/approve`, { payloadHash: body.payloadHash });
    expect(ok.status).toBe(200);

    const afterApproval = await put({ payloadHash: body.payloadHash, text: "otra cosa", visibility: "PUBLIC" });
    expect(afterApproval.status).toBe(409);
    expect((await put({ payloadHash: body.payloadHash, text: "x", visibility: "PUBLIC", extra: 1 })).status).toBe(400);
  });

  it("stores the rejection reason in the action and the audit log", async () => {
    await start();
    const created = await json(post(`${base}/posts`, { text: "Muy largo", visibility: "PUBLIC" }));
    const res = await json(post(`${base}/actions/${created.id}/reject`, { payloadHash: created.payloadHash, reason: "Muy largo" }));
    expect(res.rejectionReason).toBe("Muy largo");
    const audit = await json(fetch(`${base}/audit`));
    expect(audit.events[0]).toMatchObject({ outcome: "rejected", reason: "Muy largo" });
  });

  it("marks a draft as done and undoes it", async () => {
    const draftLog = createDraftLog(dir);
    const draft = await draftLog.record({ kind: "message_reply", threadId: "t1", input: "hola", draft: "Hola, gracias" });
    await start();
    const done = await json(post(`${base}/drafts/${draft.id}/done`, {}));
    expect(done.doneAt).toEqual(expect.any(String));
    const overview = await json(fetch(`${base}/overview`));
    expect(overview.openDrafts).toBe(0);
    const undone = await json(post(`${base}/drafts/${draft.id}/undone`, {}));
    expect(undone.doneAt).toBeUndefined();
    expect((await post(`${base}/drafts/nope/done`, {})).status).toBe(404);
  });

  it("approves with a schedule, validates the time, and unschedules", async () => {
    await start();
    const created = await json(post(`${base}/posts`, { text: "Para el lunes", visibility: "PUBLIC" }));
    const far = new Date(Date.now() + 40 * 864e5).toISOString();
    expect((await post(`${base}/actions/${created.id}/approve`, { payloadHash: created.payloadHash, scheduledFor: far })).status).toBe(400);
    expect((await post(`${base}/actions/${created.id}/approve`, { payloadHash: created.payloadHash, scheduledFor: "mañana" })).status).toBe(400);
    expect((await post(`${base}/actions/${created.id}/reject`, { payloadHash: created.payloadHash, scheduledFor: far })).status).toBe(400);

    const at = new Date(Date.now() + 2 * 864e5).toISOString();
    const approved = await json(post(`${base}/actions/${created.id}/approve`, { payloadHash: created.payloadHash, scheduledFor: at }));
    expect(approved.status).toBe("approved");
    expect(approved.scheduledFor).toBe(at);
    expect(adapter.calls).toHaveLength(0);

    const un = await json(post(`${base}/actions/${created.id}/unschedule`, {}));
    expect(un.scheduledFor).toBeUndefined();
    expect((await post(`${base}/actions/${created.id}/unschedule`, {})).status).toBe(409);
  });

  it("reports whether the assistant is configured", async () => {
    await start();
    const config = await json(fetch(`${base}/config`));
    expect(config.assistantConfigured).toBe(false);
  });

  it("rejects a pending action", async () => {
    await start();
    const created = await json(post(`${base}/posts`, { text: "Hola", visibility: "PUBLIC" }));
    const res = await post(`${base}/actions/${created.id}/reject`, { payloadHash: created.payloadHash });
    expect((await json(res)).status).toBe("rejected");
    expect((await post(`${base}/actions/${created.id}/execute`, {})).status).toBe(409);
  });

  it("requires JSON for writes and rejects unknown fields", async () => {
    await start();
    const form = await fetch(`${base}/posts`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "text=hola&visibility=PUBLIC",
    });
    expect(form.status).toBe(415);

    const extra = await post(`${base}/posts`, { text: "Hola", visibility: "PUBLIC", confirm: true });
    expect(extra.status).toBe(400);
  });

  it("enforces the dashboard token when configured", async () => {
    await start("s3cret");
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await fetch(`${base}/actions`)).status).toBe(401);
    expect((await fetch(`${base}/actions`, { headers: { Authorization: "Bearer wrong!" } })).status).toBe(401);
    expect((await fetch(`${base}/actions`, { headers: { Authorization: "Bearer s3cret" } })).status).toBe(200);
  });

  it("lists drafts and reports an overview", async () => {
    await start();
    const drafts = createDraftLog(dir);
    await drafts.record({ kind: "message_reply", threadId: "t1", input: "Hola", draft: "Hello,\n\nHola" });
    await drafts.record({ kind: "profile_update", section: "headline", proposedText: "Ingeniero", draft: "Ingeniero" });

    await drafts.record({ kind: "whatsapp_link", to: "56912345678", draft: "Llego tarde" });
    expect((await json(fetch(`${base}/drafts?kind=whatsapp_link`))).drafts).toMatchObject([{ to: "56912345678", draft: "Llego tarde" }]);
    const conv = await json(fetch(`${base}/drafts?kind=message_reply`));
    expect(conv.drafts).toHaveLength(1);
    const overview = await json(fetch(`${base}/overview`));
    expect(overview.conversations).toBe(1);
    expect(overview.profileChanges).toBe(1);
    expect(overview.publishingEnabled).toBe(true);
  });
});
