import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTikTokAdapter, type TikTokAdapterConfig, type TikTokPublishVideoInput } from "../index.js";

function makeConfig(overrides: Partial<TikTokAdapterConfig> = {}): TikTokAdapterConfig {
  return {
    accessToken: "test-access-token",
    refreshToken: "test-refresh-token",
    clientId: "test-client-id",
    clientSecret: "test-client-secret",
    ...overrides,
  };
}

function makeInput(overrides: Partial<TikTokPublishVideoInput> = {}): TikTokPublishVideoInput {
  return {
    title: "Test video #tiktok",
    visibility: "SELF_ONLY",
    video: {
      bytes: new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]), // MP4 header
      contentType: "video/mp4",
    },
    ...overrides,
  };
}

describe("TikTokAdapterImpl", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("throws if access token is missing", async () => {
    const adapter = createTikTokAdapter({ ...makeConfig(), accessToken: "" });
    await expect(adapter.publishVideo(makeInput())).rejects.toThrow("Missing or empty TikTok access token");
  });

  it("publishes a video successfully (FILE_UPLOAD flow)", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          data: {
            publish_id: "v_pub_file~v2-1.123456789",
            upload_url: "https://open-upload.tiktokapis.com/video/?upload_id=67890&upload_token=Xza123",
          },
        }),
      }) // init
      .mockResolvedValueOnce({ ok: true }); // upload video

    const adapter = createTikTokAdapter(makeConfig());
    const result = await adapter.publishVideo(makeInput());

    expect(result.publishId).toBe("v_pub_file~v2-1.123456789");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Check init call
    const initCall = fetchMock.mock.calls[0];
    if (!initCall) throw new Error("Expected init call");
    expect(initCall[0]).toContain("/v2/post/publish/video/init/");
    expect(initCall[1].method).toBe("POST");
    const initBody = JSON.parse(initCall[1].body as string);
    expect(initBody.post_info.title).toBe("Test video #tiktok");
    expect(initBody.post_info.privacy_level).toBe("SELF_ONLY");
    expect(initBody.source_info.source).toBe("FILE_UPLOAD");

    // Check upload call
    const uploadCall = fetchMock.mock.calls[1];
    if (!uploadCall) throw new Error("Expected upload call");
    expect(uploadCall[0]).toBe("https://open-upload.tiktokapis.com/video/?upload_id=67890&upload_token=Xza123");
    expect(uploadCall[1].method).toBe("PUT");
    expect(uploadCall[1].headers["Content-Type"]).toBe("video/mp4");
  });

  it("handles different visibility levels", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          data: { publish_id: "pub_123", upload_url: "https://upload.example.com" },
        }),
      })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          data: { publish_id: "pub_456", upload_url: "https://upload.example.com" },
        }),
      })
      .mockResolvedValueOnce({ ok: true });

    const adapter = createTikTokAdapter(makeConfig());
    await adapter.publishVideo(makeInput({ visibility: "EVERYONE" }));
    await adapter.publishVideo(makeInput({ visibility: "MUTUAL_FOLLOW_FRIENDS" }));

    const call1 = fetchMock.mock.calls[0];
    const call2 = fetchMock.mock.calls[2];
    if (!call1 || !call2) throw new Error("Expected calls");
    const body1 = JSON.parse(call1[1].body as string);
    const body2 = JSON.parse(call2[1].body as string);
    expect(body1.post_info.privacy_level).toBe("EVERYONE");
    expect(body2.post_info.privacy_level).toBe("MUTUAL_FOLLOW_FRIENDS");
  });

  it("includes optional post settings", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          data: { publish_id: "pub_123", upload_url: "https://upload.example.com" },
        }),
      })
      .mockResolvedValueOnce({ ok: true });

    const adapter = createTikTokAdapter(makeConfig());
    await adapter.publishVideo(makeInput({
      disableDuet: true,
      disableComment: true,
      disableStitch: true,
      videoCoverTimestampMs: 5000,
    }));

    const initCall = fetchMock.mock.calls[0];
    if (!initCall) throw new Error("Expected init call");
    const initBody = JSON.parse(initCall[1].body as string);
    expect(initBody.post_info.disable_duet).toBe(true);
    expect(initBody.post_info.disable_comment).toBe(true);
    expect(initBody.post_info.disable_stitch).toBe(true);
    expect(initBody.post_info.video_cover_timestamp_ms).toBe(5000);
  });

  it("handles TikTok API error responses", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      text: () => Promise.resolve('{"error":{"code":"invalid_parameter","message":"Invalid video format"}}'),
    });

    const adapter = createTikTokAdapter(makeConfig());
    await expect(adapter.publishVideo(makeInput())).rejects.toThrow("TikTok API request failed (400)");
  });

  it("handles upload URL error", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          data: { publish_id: "pub_123", upload_url: "https://upload.example.com" },
        }),
      })
      .mockResolvedValueOnce({ ok: false, status: 500, text: () => Promise.resolve("Internal Server Error") });

    const adapter = createTikTokAdapter(makeConfig());
    await expect(adapter.publishVideo(makeInput())).rejects.toThrow("TikTok video upload failed (500)");
  });

  it("handles missing upload_url in response", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({
        data: { publish_id: "pub_123" }, // no upload_url
      }),
    });

    const adapter = createTikTokAdapter(makeConfig());
    await expect(adapter.publishVideo(makeInput())).rejects.toThrow("TikTok initialization did not return an upload_url");
  });
});