import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
describe("AuditLog storage", () => {
  let dir: string;
  const event = (n: number) => ({
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
    actionId: `action-${n}`,
    actionType: "publish_post" as const,
    outcome: "approved" as const,
  });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "audit-store-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("writes one JSON line per event", async () => {
    const audit = createAuditLog(dir);
    await audit.append(event(1));
    await audit.append(event(2));
    const lines = (await fs.readFile(path.join(dir, "audit.jsonl"), "utf-8")).trim().split("\n");
    expect(lines.map((l) => (JSON.parse(l) as { actionId: string }).actionId)).toEqual(["action-1", "action-2"]);
  });

  it("migrates the old audit.json on the first write and keeps the order", async () => {
    await fs.writeFile(path.join(dir, "audit.json"), JSON.stringify([event(1), event(2)]));
    const audit = createAuditLog(dir);
    expect((await audit.readAll()).map((e) => e.actionId)).toEqual(["action-1", "action-2"]);

    await audit.append(event(3));
    await expect(fs.stat(path.join(dir, "audit.json"))).rejects.toThrow();
    expect((await audit.readAll()).map((e) => e.actionId)).toEqual(["action-1", "action-2", "action-3"]);
  });

  it("skips a line cut by a crash mid-write", async () => {
    await fs.writeFile(path.join(dir, "audit.jsonl"), `${JSON.stringify(event(1))}\n{"timestamp":"20`);
    const audit = createAuditLog(dir);
    expect((await audit.readAll()).map((e) => e.actionId)).toEqual(["action-1"]);
  });

  it("rotates past the size limit, keeps the newest files and reads across them", async () => {
    const audit = createAuditLog(dir, { maxBytes: 200, keepFiles: 2 });
    for (let n = 1; n <= 12; n++) await audit.append(event(n));

    const rotated = (await fs.readdir(dir)).filter((f) => /^audit-.*\.jsonl$/.test(f));
    expect(rotated).toHaveLength(2);

    const all = (await audit.readAll()).map((e) => e.actionId);
    expect(all.at(-1)).toBe("action-12");
    expect(all).not.toContain("action-1");

    const recent = (await audit.readRecent(4)).map((e) => e.actionId);
    expect(recent).toEqual(["action-9", "action-10", "action-11", "action-12"]);
  });

  it("keeps every event when processes append at the same time", async () => {
    const a = createAuditLog(dir);
    const b = createAuditLog(dir);
    await Promise.all(Array.from({ length: 20 }, (_, n) => (n % 2 ? a : b).append(event(n))));
    expect(await a.readAll()).toHaveLength(20);
  });
});
