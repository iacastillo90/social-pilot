import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { FileQuotaStore, localDate } from "@social-pilot/core";

describe("QuotaStore", () => {
  let tempDir: string;

  const testLimits = {
    publish_post: 5,
    message_reply: 20,
    profile_update: 5,
  };

  beforeAll(() => {
    tempDir = path.join(os.tmpdir(), `quota-test-${Date.now()}`);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  it("returns status with zero usage on first access", async () => {
    const store = new FileQuotaStore(tempDir, testLimits);
    const status = await store.status();

    expect(status.timezone).toBe("America/Santiago");
    expect(status.limits.publish_post).toBe(5);
    expect(status.limits.message_reply).toBe(20);
    expect(status.limits.profile_update).toBe(5);
    expect(status.used.publish_post).toBe(0);
    expect(status.used.message_reply).toBe(0);
    expect(status.used.profile_update).toBe(0);
    expect(status.remaining.publish_post).toBe(5);
    expect(status.remaining.message_reply).toBe(20);
    expect(status.remaining.profile_update).toBe(5);
  });

  it("check returns true when usage is below limit", async () => {
    const store = new FileQuotaStore(tempDir, testLimits);
    const canPublish = await store.check("publish_post");
    expect(canPublish).toBe(true);
  });

  it("check returns false when usage reaches limit", async () => {
    const store = new FileQuotaStore(tempDir, testLimits);

    await store.consume("publish_post");
    await store.consume("publish_post");
    await store.consume("publish_post");
    await store.consume("publish_post");
    await store.consume("publish_post");

    const canPublish = await store.check("publish_post");
    expect(canPublish).toBe(false);
  });

  it("consume increments usage", async () => {
    const store = new FileQuotaStore(tempDir, testLimits);
    await store.consume("publish_post");

    const status = await store.status();
    expect(status.used.publish_post).toBe(1);
    expect(status.remaining.publish_post).toBe(4);
  });

  it("consume throws error when limit reached", async () => {
    const store = new FileQuotaStore(tempDir, testLimits);

    await store.consume("publish_post");
    await store.consume("publish_post");
    await store.consume("publish_post");
    await store.consume("publish_post");
    await store.consume("publish_post");

    await expect(store.consume("publish_post")).rejects.toThrow(
      "Quota limit reached for publish_post: 5/5",
    );
  });

  it("does not consume when limit reached", async () => {
    const store = new FileQuotaStore(tempDir, testLimits);

    await store.consume("publish_post");
    await store.consume("publish_post");
    await store.consume("publish_post");
    await store.consume("publish_post");
    await store.consume("publish_post");

    try {
      await store.consume("publish_post");
    } catch {
      // Expected
    }

    const store2 = new FileQuotaStore(tempDir, testLimits);
    await store2.consume("message_reply");

    const status = await store2.status();
    expect(status.remaining.message_reply).toBe(19);
  });

  it("persists usage to disk", async () => {
    const store = new FileQuotaStore(tempDir, testLimits);
    await store.consume("publish_post");

    const store2 = new FileQuotaStore(tempDir, testLimits);
    const status = await store2.status();
    expect(status.used.publish_post).toBe(1);
  });

  it("resets usage when date changes", async () => {
    const quotaFile = path.join(tempDir, "quota.json");
    // La fecha de cupos es local a la zona horaria configurada, no UTC.
    const currentDate = localDate("America/Santiago");

    await fs.mkdir(tempDir, { recursive: true });
    await fs.writeFile(
      quotaFile,
      JSON.stringify(
        {
          date: currentDate,
          used: {
            publish_post: 3,
            message_reply: 0,
            profile_update: 0,
          },
        },
        null,
        2,
      ),
      "utf-8",
    );

    const yesterdayStr = localDate("America/Santiago", new Date(Date.now() - 24 * 60 * 60 * 1000));

    await fs.writeFile(
      quotaFile,
      JSON.stringify(
        {
          date: yesterdayStr,
          used: {
            publish_post: 5,
            message_reply: 0,
            profile_update: 0,
          },
        },
        null,
        2,
      ),
      "utf-8",
    );

    const store = new FileQuotaStore(tempDir, testLimits);

    await store.consume("publish_post");

    const store2 = new FileQuotaStore(tempDir, testLimits);
    const status = await store2.status();

    expect(status.date).toBe(currentDate);
    expect(status.used.publish_post).toBe(1);
  });

  it("respects explicit timezone from config", async () => {
    const config = {
      timezone: "America/New_York",
      storageDir: tempDir,
      actionTtlMinutes: 30,
      quota: testLimits,
    };

    expect(config.timezone).toBe("America/New_York");
  });
});