import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMetaAdapter, type MetaAdapterConfig, type MetaPublishPostInput } from "../index.js";

type MetaAdapterConfigTest = MetaAdapterConfig & { mediaPublicBaseUrl?: string };

function makeConfig(overrides: Partial<MetaAdapterConfigTest> = {}): MetaAdapterConfigTest {
  const config: MetaAdapterConfigTest = {
    accessToken: "test-access-token",
    refreshToken: "test-refresh-token",
    clientId: "test-client-id",
    clientSecret: "test-client-secret",
    igUserId: "17841400000000000",
    mediaPublicBaseUrl: "https://cdn.example.com/media",
  };
  const result = { ...config };
  for (const key of Object.keys(overrides) as (keyof MetaAdapterConfigTest)[]) {
    const value = overrides[key];
    if (value === undefined) {
      delete (result as Record<string, unknown>)[key];
    } else {
      (result as Record<string, unknown>)[key] = value;
    }
  }
  return result as MetaAdapterConfigTest;
}

function makeInput(overrides: Partial<MetaPublishPostInput> = {}): MetaPublishPostInput {
  return {
    text: "Hola Instagram!",
    visibility: "PUBLIC",
    ...overrides,
  };
}

describe("MetaAdapterImpl", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("throws if access token is missing", async () => {
    const adapter = createMetaAdapter({ ...makeConfig(), accessToken: "" });
    await expect(adapter.publishPost(makeInput())).rejects.toThrow("Missing or empty Meta access token");
  });

  it("throws if igUserId is missing", async () => {
    const adapter = createMetaAdapter({ ...makeConfig(), igUserId: "" });
    await expect(adapter.publishPost(makeInput())).rejects.toThrow("Missing Instagram User ID");
  });

  it("throws if mediaPublicBaseUrl is missing when image is provided", async () => {
    const config = makeConfig({});
    delete config.mediaPublicBaseUrl;
    const adapter = createMetaAdapter(config);
    await expect(adapter.publishPost(makeInput({ image: { bytes: new Uint8Array([1, 2, 3]), contentType: "image/jpeg" } })))
      .rejects.toThrow("mediaPublicBaseUrl is required");
  });

  it("publishes a text-only post successfully", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: "media_container_123" }) }) // create media
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: "post_456" }) }); // publish

    const adapter = createMetaAdapter(makeConfig({}));
    const result = await adapter.publishPost(makeInput());

    expect(result.postId).toBe("post_456");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("uploads image and publishes with image", async () => {
    const imageBytes = new Uint8Array([0xff, 0xd8, 0xff]); // JPEG header

    fetchMock
      .mockResolvedValueOnce({ ok: true }) // upload image to hosting
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: "media_container_789" }) }) // create media
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: "post_999" }) }); // publish

    const adapter = createMetaAdapter(makeConfig());
    const result = await adapter.publishPost(makeInput({
      image: { bytes: imageBytes, contentType: "image/jpeg", altText: "Mi foto" },
    }));

    expect(result.postId).toBe("post_999");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const uploadCall = fetchMock.mock.calls[0];
    if (!uploadCall) throw new Error("Expected upload call");
    expect(uploadCall[0]).toContain("https://cdn.example.com/media/");
    expect(uploadCall[1].method).toBe("PUT");
    expect(uploadCall[1].headers["Content-Type"]).toBe("image/jpeg");
  });

  it("refreshes token on 401 and retries", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 401, text: () => Promise.resolve("Unauthorized") }) // first create media fails
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ access_token: "new-access-token", refresh_token: "new-refresh-token" }) }) // token refresh
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: "media_container_retry" }) }) // retry create media
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: "post_retry" }) }); // publish

    const onTokenRefresh = vi.fn();
    const adapter = createMetaAdapter(makeConfig({ onTokenRefresh }));
    const result = await adapter.publishPost(makeInput());

    expect(result.postId).toBe("post_retry");
    expect(onTokenRefresh).toHaveBeenCalledWith({
      accessToken: "new-access-token",
      refreshToken: "new-refresh-token",
    });
  });

  it("handles Meta API error responses", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 400, text: () => Promise.resolve('{"error":{"message":"Invalid parameter"}}') });

    const config = makeConfig({});
    delete config.mediaPublicBaseUrl;
    const adapter = createMetaAdapter(config);
    await expect(adapter.publishPost(makeInput())).rejects.toThrow("Meta API request failed (400)");
  });

  it("uses environment variables as fallback", async () => {
    process.env.META_ACCESS_TOKEN = "env-access-token";
    process.env.META_IG_USER_ID = "17841400000000001";
    process.env.META_REFRESH_TOKEN = "env-refresh-token";
    process.env.META_CLIENT_ID = "env-client-id";
    process.env.META_CLIENT_SECRET = "env-client-secret";

    fetchMock
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: "media_container_env" }) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ id: "post_env" }) });

    const config: MetaAdapterConfig = { accessToken: "", mediaPublicBaseUrl: "" };
    delete config.mediaPublicBaseUrl;
    const adapter = createMetaAdapter(config);
    const result = await adapter.publishPost(makeInput());

    expect(result.postId).toBe("post_env");

    delete process.env.META_ACCESS_TOKEN;
    delete process.env.META_IG_USER_ID;
    delete process.env.META_REFRESH_TOKEN;
    delete process.env.META_CLIENT_ID;
    delete process.env.META_CLIENT_SECRET;
  });
});