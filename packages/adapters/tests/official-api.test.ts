import { describe, expect, it } from "vitest";

import { NotImplementedError } from "@social-pilot/core";

import { BrowserAdapterImpl, OfficialApiAdapterImpl } from "@social-pilot/adapters";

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
  describe("publishPost", () => {
    it("throws NotImplementedError when called with valid token", async () => {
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
  it("throws explicit error when token is empty", async () => {
    const adapter = new OfficialApiAdapterImpl({
      accessToken: "",
      apiVersion: "v2",
    });

    await expect(
      adapter.publishPost({
        text: "Hello world",
        visibility: "PUBLIC",
      }),
    ).rejects.toThrow("Missing or empty OAuth access token. Set ACCESS_TOKEN environment variable.");
  });

  it("throws explicit error when token is whitespace only", async () => {
    const adapter = new OfficialApiAdapterImpl({
      accessToken: "   ",
      apiVersion: "v2",
    });

    await expect(
      adapter.publishPost({
        text: "Hello world",
        visibility: "PUBLIC",
      }),
    ).rejects.toThrow("Missing or empty OAuth access token. Set ACCESS_TOKEN environment variable.");
  });
});