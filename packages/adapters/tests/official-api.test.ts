import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { NotImplementedError } from "@social-pilot/core";
import { BrowserAdapterImpl } from "@social-pilot/adapters";
import { OfficialApiAdapterImpl } from "@social-pilot/adapters";

describe("BrowserAdapter", () => {
  describe("read", () => {
    it("throws NotImplementedError (phase B is disabled)", async () => {
      const adapter = new BrowserAdapterImpl();

      await expect(adapter.read("https://linkedin.com")).rejects.toThrow(
        new NotImplementedError("BrowserAdapter.read (phase B is disabled)"),
      );
    });
  });

  describe("act", () => {
    it("throws NotImplementedError (phase B is disabled)", async () => {
      const adapter = new BrowserAdapterImpl();

      await expect(adapter.act("click button")).rejects.toThrow(
        new NotImplementedError("BrowserAdapter.act (phase B is disabled)"),
      );
    });
  });
});

describe("OfficialApiAdapterImpl", () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = path.join(os.tmpdir(), `official-api-adapter-test-${Date.now()}`);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  describe("publishPost", () => {
    it("throws NotImplementedError when called", async () => {
      const adapter = new OfficialApiAdapterImpl({
        accessToken: "test-token",
        apiVersion: "v2",
      });

      await expect(
        adapter.publishPost({
          text: "Hello world",
          visibility: "PUBLIC",
        }),
      ).rejects.toThrow(new NotImplementedError("OfficialApiAdapter.publishPost"));
    });
  });
});

describe("OfficialApiAdapterImpl with missing token", () => {
  it("throws error when token is empty", async () => {
    const adapter = new OfficialApiAdapterImpl({
      accessToken: "",
      apiVersion: "v2",
    });

    await expect(
      adapter.publishPost({
        text: "Hello world",
        visibility: "PUBLIC",
      }),
    ).rejects.toThrow(new NotImplementedError("OfficialApiAdapter.publishPost"));
  });
});