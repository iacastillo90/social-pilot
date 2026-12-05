import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createAuditLog } from "@social-pilot/core";

describe("AuditLog", () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = path.join(os.tmpdir(), `audit-test-${Date.now()}`);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  it("appends events in order with required fields", async () => {
    const audit = createAuditLog(tempDir);

    await audit.append({
      timestamp: "2024-01-01T00:00:00.000Z",
      actionId: "action-1",
      actionType: "publish_post",
      outcome: "approved",
    });

    await audit.append({
      timestamp: "2024-01-01T00:01:00.000Z",
      actionId: "action-2",
      actionType: "message_reply",
      outcome: "pending",
    });

    const events = await audit.readAll();
    expect(events).toHaveLength(2);
    expect(events[0]?.timestamp).toBe("2024-01-01T00:00:00.000Z");
    expect(events[1]?.timestamp).toBe("2024-01-01T00:01:00.000Z");
  });

  it("persists events to disk", async () => {
    const audit = createAuditLog(tempDir);

    await audit.append({
      timestamp: "2024-01-01T00:00:00.000Z",
      actionId: "action-1",
      actionType: "publish_post",
      outcome: "rejected",
    });

    const audit2 = createAuditLog(tempDir);
    const events = await audit2.readAll();
    expect(events).toHaveLength(1);
    expect(events[0]?.actionId).toBe("action-1");
  });

  it("stores detail field", async () => {
    const audit = createAuditLog(tempDir);

    await audit.append({
      timestamp: "2024-01-01T00:00:00.000Z",
      actionId: "action-1",
      actionType: "publish_post",
      outcome: "approved",
      detail: "User ivan approved via CLI",
    });

    const events = await audit.readAll();
    expect(events).toHaveLength(1);
    expect(events[0]?.detail).toBe("User ivan approved via CLI");
  });

  it("returns empty array when no events exist", async () => {
    const audit = createAuditLog(tempDir);

    const events = await audit.readAll();
    expect(events).toEqual([]);
  });
});