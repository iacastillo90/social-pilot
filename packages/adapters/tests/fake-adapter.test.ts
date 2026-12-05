import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { FakeAdapter } from "@social-pilot/adapters";

describe("FakeAdapter", () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = path.join(os.tmpdir(), `fake-adapter-test-${Date.now()}`);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  describe("publishPost", () => {
    it("publishes a post and returns a postUrn", async () => {
      const adapter = new FakeAdapter();

      const result = await adapter.publishPost({
        text: "Hello world",
        visibility: "PUBLIC",
      });

      expect(result.postUrn).toBe("urn:li:share:fake-1");
    });

    it("increments the postUrn counter for each call", async () => {
      const adapter = new FakeAdapter();

      const result1 = await adapter.publishPost({
        text: "First post",
        visibility: "PUBLIC",
      });
      const result2 = await adapter.publishPost({
        text: "Second post",
        visibility: "CONNECTIONS",
      });

      expect(result1.postUrn).toBe("urn:li:share:fake-1");
      expect(result2.postUrn).toBe("urn:li:share:fake-2");
    });

    it("records all calls made to it", async () => {
      const adapter = new FakeAdapter();

      await adapter.publishPost({
        text: "Test post 1",
        visibility: "PUBLIC",
      });
      await adapter.publishPost({
        text: "Test post 2",
        visibility: "CONNECTIONS",
      });

      expect(adapter.calls).toHaveLength(2);
      expect(adapter.calls[0]).toEqual({
        text: "Test post 1",
        visibility: "PUBLIC",
      });
      expect(adapter.calls[1]).toEqual({
        text: "Test post 2",
        visibility: "CONNECTIONS",
      });
    });

    it("accepts PUBLIC visibility", async () => {
      const adapter = new FakeAdapter();

      const result = await adapter.publishPost({
        text: "Public post",
        visibility: "PUBLIC",
      });

      expect(result).toBeDefined();
      expect(result.postUrn).toMatch(/^urn:li:share:/);
    });

    it("accepts CONNECTIONS visibility", async () => {
      const adapter = new FakeAdapter();

      const result = await adapter.publishPost({
        text: "Connections only post",
        visibility: "CONNECTIONS",
      });

      expect(result).toBeDefined();
      expect(result.postUrn).toMatch(/^urn:li:share:/);
    });
  });
});