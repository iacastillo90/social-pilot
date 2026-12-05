import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApprovalsStore } from "@social-pilot/core";

describe("ApprovalsStore", () => {
  let tempDir: string;
  let store: ReturnType<typeof createApprovalsStore>;

  beforeAll(async () => {
    tempDir = path.join(os.tmpdir(), `approvals-test-${Date.now()}`);
  });

  beforeEach(() => {
    store = createApprovalsStore(tempDir);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  it("creates a pending action with a stable SHA-256 hash", async () => {
    const input = {
      type: "publish_post" as const,
      payload: { text: "Hello world", visibility: "PUBLIC" as const },
    };

    const action1 = await store.create(input);
    const action2 = await store.create(input);

    expect(action1.status).toBe("pending");
    expect(action2.status).toBe("pending");
    expect(action1.payloadHash).toBe(action2.payloadHash);
    expect(action1.payloadHash.length).toBe(64);
  });

  it("generates different hash when payload changes", async () => {
    const input1 = {
      type: "publish_post" as const,
      payload: { text: "Hello world", visibility: "PUBLIC" as const },
    };

    const input2 = {
      type: "publish_post" as const,
      payload: { text: "Hello world!", visibility: "PUBLIC" as const },
    };

    const action1 = await store.create(input1);
    const action2 = await store.create(input2);

    expect(action1.payloadHash).not.toBe(action2.payloadHash);
  });

  it("gets an existing action by id", async () => {
    const input = {
      type: "publish_post" as const,
      payload: { text: "Test", visibility: "PUBLIC" as const },
    };

    const created = await store.create(input);
    const retrieved = await store.get(created.id);

    expect(retrieved).not.toBeNull();
    expect(retrieved?.id).toBe(created.id);
    expect(retrieved?.status).toBe("pending");
    expect(retrieved?.payloadHash).toBe(created.payloadHash);
  });

  it("returns null when action id not found", async () => {
    const result = await store.get("nonexistent-id");
    expect(result).toBeNull();
  });

  it("lists all actions or filters by status", async () => {
    const action1 = await store.create({
      type: "publish_post",
      payload: { text: "Post 1", visibility: "PUBLIC" },
    });

    await store.create({
      type: "message_reply",
      payload: { threadId: "t1", message: "Reply" },
    });

    const all = await store.list();
    expect(all).toHaveLength(2);

    const pending = await store.list("pending");
    expect(pending).toHaveLength(2);

    await store.approve(action1.id);

    const approved = await store.list("approved");
    expect(approved).toHaveLength(1);
    expect(approved[0]!.id).toBe(action1.id);
  });

  it("approves a pending action", async () => {
    const created = await store.create({
      type: "publish_post",
      payload: { text: "Test", visibility: "PUBLIC" },
    });

    const approved = await store.approve(created.id);

    expect(approved.status).toBe("approved");
    expect(approved.payload).toEqual(created.payload);
  });

  it("rejects a pending action", async () => {
    const created = await store.create({
      type: "publish_post",
      payload: { text: "Test", visibility: "PUBLIC" },
    });

    const rejected = await store.reject(created.id);

    expect(rejected.status).toBe("rejected");
  });

  it("marks an approved action as executed", async () => {
    const created = await store.create({
      type: "publish_post",
      payload: { text: "Test", visibility: "PUBLIC" },
    });

    const approved = await store.approve(created.id);
    const executed = await store.markExecuted(approved.id);

    expect(executed.status).toBe("executed");
  });

  it("does not allow double approval", async () => {
    const created = await store.create({
      type: "publish_post",
      payload: { text: "Test", visibility: "PUBLIC" },
    });

    await store.approve(created.id);

    await expect(store.approve(created.id)).rejects.toThrow(
      'Cannot approve action: action is not in "pending" status',
    );
  });

  it("does not allow double execution", async () => {
    const created = await store.create({
      type: "publish_post",
      payload: { text: "Test", visibility: "PUBLIC" },
    });

    const approved = await store.approve(created.id);
    await store.markExecuted(approved.id);

    await expect(store.markExecuted(approved.id)).rejects.toThrow(
      'Cannot execute action: action is not in "approved" status',
    );
  });

  it("does not allow approving an expired action", async () => {
    const input = {
      type: "publish_post" as const,
      payload: { text: "Test", visibility: "PUBLIC" as const },
    };

    const created = await store.create(input);

    const actionsFile = path.join(tempDir, "actions.json");
    const data = await fs.readFile(actionsFile, "utf-8");
    const actions = JSON.parse(data);

    const expiredAction = actions.find((a: { id: string }) => a.id === created.id);
    expiredAction.expiresAt = new Date(Date.now() - 1000).toISOString();
    expiredAction.status = "pending";

    await fs.writeFile(actionsFile, JSON.stringify(actions, null, 2), "utf-8");

    await expect(store.approve(created.id)).rejects.toThrow(
      "Cannot approve action: action has expired",
    );
  });

  it("lists expired actions correctly", async () => {
    const input = {
      type: "publish_post" as const,
      payload: { text: "Test", visibility: "PUBLIC" as const },
    };

    const created = await store.create(input);

    const actionsFile = path.join(tempDir, "actions.json");
    const data = await fs.readFile(actionsFile, "utf-8");
    const actions = JSON.parse(data);

    const expiredAction = actions.find((a: { id: string }) => a.id === created.id);
    expiredAction.expiresAt = new Date(Date.now() - 1000).toISOString();

    await fs.writeFile(actionsFile, JSON.stringify(actions, null, 2), "utf-8");

    const expiredList = await store.list("expired");
    const found = expiredList.find((a: { id: string }) => a.id === created.id);

    expect(found).toBeDefined();
  });
});