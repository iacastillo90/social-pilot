import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createQuotaStore, loadConfig } from "@social-pilot/core";

describe("QuotaStore", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "social-pilot-quota-test-"));
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("checks limits, consumes quota, and returns status correctly", async () => {
    const config = loadConfig({
      storageDir: tempDir,
      quota: { publish_post: 2, draft_message_reply: 5, draft_profile_update: 5 },
    });
    const store = createQuotaStore({ config });

    const initialStatus = await store.status();
    expect(initialStatus.limits.publish_post).toBe(2);
    expect(initialStatus.used.publish_post).toBe(0);
    expect(initialStatus.remaining.publish_post).toBe(2);

    expect(await store.check("publish_post")).toBe(true);

    await store.consume("publish_post");
    let status = await store.status();
    expect(status.used.publish_post).toBe(1);
    expect(status.remaining.publish_post).toBe(1);

    expect(await store.check("publish_post")).toBe(true);
    await store.consume("publish_post");

    status = await store.status();
    expect(status.used.publish_post).toBe(2);
    expect(status.remaining.publish_post).toBe(0);

    expect(await store.check("publish_post")).toBe(false);
    await expect(store.consume("publish_post")).rejects.toThrow();
  });

  it("resets quota on local date change in configured timezone", async () => {
    // Fixed clock simulating 2026-06-01T12:00:00Z
    let fakeTime = new Date("2026-06-01T12:00:00Z");
    const clock = () => fakeTime;

    const config = loadConfig({
      storageDir: tempDir,
      timezone: "America/Santiago",
      quota: { publish_post: 1, draft_message_reply: 5, draft_profile_update: 5 },
    });

    const store = createQuotaStore({ config, clock });
    expect(await store.check("publish_post")).toBe(true);
    await store.consume("publish_post");
    expect(await store.check("publish_post")).toBe(false);

    // Advance time to next day: 2026-06-02T12:00:00Z
    fakeTime = new Date("2026-06-02T12:00:00Z");

    const statusAfterDayChange = await store.status();
    expect(statusAfterDayChange.used.publish_post).toBe(0);
    expect(statusAfterDayChange.remaining.publish_post).toBe(1);
    expect(await store.check("publish_post")).toBe(true);
  });

  it("persists state across separate store instances atomically", async () => {
    const config = loadConfig({
      storageDir: tempDir,
      quota: { publish_post: 3, draft_message_reply: 5, draft_profile_update: 5 },
    });

    const store1 = createQuotaStore({ config });
    await store1.consume("publish_post");
    await store1.consume("publish_post");

    const store2 = createQuotaStore({ config });
    const status2 = await store2.status();
    expect(status2.used.publish_post).toBe(2);
    expect(status2.remaining.publish_post).toBe(1);

    await store2.consume("publish_post");
    const store3 = createQuotaStore({ config });
    expect(await store3.check("publish_post")).toBe(false);
  });
});
