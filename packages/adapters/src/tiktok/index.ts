export type {
  TikTokAdapter,
  TikTokAdapterConfig,
  TikTokPublishVideoInput,
  TikTokPublishVideoResult,
} from "./types.js";

import type {
  TikTokAdapter,
  TikTokAdapterConfig,
  TikTokPublishVideoInput,
  TikTokPublishVideoResult,
} from "./types.js";

const DEFAULT_TIKTOK_BASE_URL = "https://open.tiktokapis.com";
const TIKTOK_API_VERSION = "v2";

export class TikTokAdapterImpl implements TikTokAdapter {
  private accessToken: string;
  private refreshToken?: string;

  constructor(private readonly config: TikTokAdapterConfig) {
    this.accessToken = config.accessToken;
    const refreshToken = config.refreshToken ?? process.env.TIKTOK_REFRESH_TOKEN;
    if (refreshToken) {
      this.refreshToken = refreshToken;
    }
  }

  private validateConfig(): void {
    const token = this.accessToken || process.env.TIKTOK_ACCESS_TOKEN;
    if (!token || token.trim() === "") {
      throw new Error("Missing or empty TikTok access token. Set TIKTOK_ACCESS_TOKEN environment variable.");
    }
  }

  private getFetch(): typeof fetch {
    return this.config.fetchFn ?? fetch;
  }

  private getBaseUrl(): string {
    return this.config.baseUrl ?? DEFAULT_TIKTOK_BASE_URL;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    this.validateConfig();
    const fetchImpl = this.getFetch();
    const url = `${this.getBaseUrl()}/${TIKTOK_API_VERSION}${path}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
    };

    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }

    const res = await fetchImpl(url, init);

    if (!res.ok) {
      const errorText = await res.text().catch(() => "");
      throw new Error(`TikTok API request failed (${res.status}): ${errorText || res.statusText}`);
    }

    return res.json() as Promise<T>;
  }

  async publishVideo(input: TikTokPublishVideoInput): Promise<TikTokPublishVideoResult> {
    const initResponse = await this.request<{ data: { publish_id: string; upload_url?: string } }>(
      "POST",
      "/post/publish/video/init/",
      {
        post_info: {
          title: input.title,
          privacy_level: input.visibility,
          disable_duet: input.disableDuet ?? false,
          disable_comment: input.disableComment ?? false,
          disable_stitch: input.disableStitch ?? false,
          video_cover_timestamp_ms: input.videoCoverTimestampMs ?? 0,
        },
        source_info: {
          source: "FILE_UPLOAD",
          video_size: input.video.bytes.length,
          chunk_size: input.video.bytes.length,
          total_chunk_count: 1,
        },
      },
    );

    const { publish_id, upload_url } = initResponse.data;
    if (!upload_url) {
      throw new Error("TikTok initialization did not return an upload_url");
    }

    const fetchImpl = this.getFetch();
    const res = await fetchImpl(upload_url, {
      method: "PUT",
      headers: {
        "Content-Type": input.video.contentType,
        "Content-Length": input.video.bytes.length.toString(),
        "Content-Range": `bytes 0-${input.video.bytes.length - 1}/${input.video.bytes.length}`,
      },
      body: input.video.bytes,
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => "");
      throw new Error(`TikTok video upload failed (${res.status}): ${errorText || res.statusText}`);
    }

    return { publishId: publish_id };
  }
}

export function createTikTokAdapter(config: TikTokAdapterConfig): TikTokAdapter {
  return new TikTokAdapterImpl(config);
}
