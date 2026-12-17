import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ActionService,
  createApprovalsStore,
  createAuditLog,
  createDraftLog,
  EXECUTING_TIMEOUT_MS,
  FileQuotaStore,
  INTERRUPTED_ERROR,
  type PostPublisher,
} from "@social-pilot/core";

describe("interrupted publications", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "recovery-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function claimed() {
    const store = createApprovalsStore(dir);
    const action = await store.create({ type: "publish_post", payload: { text: "Hola", visibility: "PUBLIC" } });
    await store.approve(action.id);
    const executing = await store.claimForExecution(action.id);
    return { store, executing };
  }

  it("records when the publication started and clears it when it ends", async () => {
    const { store, executing } = await claimed();
    expect(executing.executingSince).toBeDefined();
    const done = await store.completeExecution(executing.id, { ok: true });
    expect(done.executingSince).toBeUndefined();
  });

  it("leaves a recent publication alone and fails one stuck past the timeout", async () => {
    const { store, executing } = await claimed();
    const started = Date.parse(executing.executingSince ?? "");

    expect(await store.recoverInterrupted(EXECUTING_TIMEOUT_MS, new Date(started + 60_000))).toEqual([]);
    expect((await store.get(executing.id))?.status).toBe("executing");

    const later = new Date(started + EXECUTING_TIMEOUT_MS + 1);
    const recovered = await store.recoverInterrupted(EXECUTING_TIMEOUT_MS, later);
    expect(recovered.map((a) => a.id)).toEqual([executing.id]);
    const stored = await store.get(executing.id);
    expect(stored).toMatchObject({ status: "failed", error: INTERRUPTED_ERROR });
    expect(stored?.executingSince).toBeUndefined();
  });

  it("uses the approval time for actions saved before executingSince existed", async () => {
    const { store, executing } = await claimed();
    const file = path.join(dir, "actions.json");
    const raw = JSON.parse(await fs.readFile(file, "utf-8")) as Record<string, unknown>[];
    for (const a of raw) delete a.executingSince;
    await fs.writeFile(file, JSON.stringify(raw));

    const approvedAt = Date.parse((await store.get(executing.id))?.approvedAt ?? "");
    const recovered = await store.recoverInterrupted(EXECUTING_TIMEOUT_MS, new Date(approvedAt + EXECUTING_TIMEOUT_MS + 1));
    expect(recovered).toHaveLength(1);
  });

  it("audits the recovery and never calls the network again", async () => {
    const { executing } = await claimed();
    const calls: unknown[] = [];
    const publisher: PostPublisher = {
      publishPost: (input) => {
        calls.push(input);
        return Promise.resolve({ postUrn: "urn:li:share:x" });
      },
    };
    const auditLog = createAuditLog(dir);
    const service = new ActionService({
      approvalsStore: createApprovalsStore(dir),
      auditLog,
      quotaStore: new FileQuotaStore(dir, { publish_post: 5, message_reply: 5, profile_update: 5 }, "America/Santiago"),
      draftLog: createDraftLog(dir),
      publisher,
    });
    const later = new Date(Date.parse(executing.executingSince ?? "") + EXECUTING_TIMEOUT_MS + 1);
    const recovered = await service.recoverInterrupted(EXECUTING_TIMEOUT_MS, later);
    expect(recovered).toHaveLength(1);
    expect(calls).toHaveLength(0);
    expect((await auditLog.readAll()).at(-1)).toMatchObject({ actionId: executing.id, outcome: "error", detail: INTERRUPTED_ERROR });
  });
});
