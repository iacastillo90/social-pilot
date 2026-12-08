export type {
  MetaAdapter,
  MetaAdapterConfig,
  MetaPublishPostInput,
  MetaPublishPostResult,
} from "./types.js";

import type {
  MetaAdapter,
  MetaAdapterConfig,
  MetaPublishPostInput,
  MetaPublishPostResult,
} from "./types.js";

const DEFAULT_META_BASE_URL = "https://graph.facebook.com";
const META_API_VERSION = "v20.0";

export class MetaAdapterImpl implements MetaAdapter {
  private accessToken: string;
  private refreshToken?: string;

  constructor(private readonly config: MetaAdapterConfig) {
    this.accessToken = config.accessToken;
    const refreshToken = config.refreshToken ?? process.env.META_REFRESH_TOKEN;
    if (refreshToken) {
      this.refreshToken = refreshToken;
    }
  }

  private validateConfig(): void {
    const token = this.accessToken || process.env.META_ACCESS_TOKEN;
    if (!token || token.trim() === "") {
      throw new Error("Missing or empty Meta access token. Set META_ACCESS_TOKEN environment variable.");
    }
    const igUserId = this.config.igUserId ?? process.env.META_IG_USER_ID;
    if (!igUserId) {
      throw new Error("Missing Instagram User ID. Set igUserId in config or META_IG_USER_ID environment variable.");
    }
  }

  private getFetch(): typeof fetch {
    return this.config.fetchFn ?? fetch;
  }

  private getBaseUrl(): string {
    return this.config.baseUrl ?? DEFAULT_META_BASE_URL;
  }

  private getIgUserId(): string {
    return this.config.igUserId ?? process.env.META_IG_USER_ID ?? "";
  }

  private async refreshAccessToken(): Promise<string> {
    const refreshToken = this.refreshToken;
    const clientId = this.config.clientId ?? process.env.META_CLIENT_ID;
    const clientSecret = this.config.clientSecret ?? process.env.META_CLIENT_SECRET;

    if (!refreshToken || !clientId || !clientSecret) {
      throw new Error("Missing refreshToken, clientId, or clientSecret for Meta token refresh.");
    }

    const fetchImpl = this.getFetch();
    const params = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    });

    const res = await fetchImpl(`${this.getBaseUrl()}/${META_API_VERSION}/oauth/access_token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => "");
      throw new Error(`Meta token refresh failed (${res.status}): ${errorText || res.statusText}`);
    }

    const data = (await res.json()) as { access_token?: string; refresh_token?: string };
    if (!data.access_token) {
      throw new Error("Invalid Meta token response payload.");
    }

    this.accessToken = data.access_token;
    if (data.refresh_token) {
      this.refreshToken = data.refresh_token;
    }

    await this.config.onTokenRefresh?.({
      accessToken: this.accessToken,
      ...(this.refreshToken ? { refreshToken: this.refreshToken } : {}),
    });

    return this.accessToken;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    this.validateConfig();

    const fetchImpl = this.getFetch();
    const url = `${this.getBaseUrl()}/${META_API_VERSION}${path}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.accessToken}`,
    };

    let requestBody: string | undefined;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      requestBody = JSON.stringify(body);
    }

    const init: RequestInit = { method, headers };
    if (requestBody !== undefined) init.body = requestBody;

    const res = await fetchImpl(url, init);

    if (res.status === 401 && this.refreshToken) {
      await this.refreshAccessToken();
      headers.Authorization = `Bearer ${this.accessToken}`;
      const retryInit: RequestInit = { method, headers };
      if (requestBody !== undefined) retryInit.body = requestBody;
      const retryRes = await fetchImpl(url, retryInit);
      if (!retryRes.ok) {
        const errorText = await retryRes.text().catch(() => "");
        throw new Error(`Meta API request failed (${retryRes.status}): ${errorText || retryRes.statusText}`);
      }
      return retryRes.json() as Promise<T>;
    }

    if (!res.ok) {
      const errorText = await res.text().catch(() => "");
      throw new Error(`Meta API request failed (${res.status}): ${errorText || res.statusText}`);
    }

    return res.json() as Promise<T>;
  }

  private async uploadImageToHosting(image: MetaPublishPostInput["image"]): Promise<string> {
    if (!image) throw new Error("No image provided for hosting");

    if (!this.config.mediaPublicBaseUrl) {
      throw new Error("mediaPublicBaseUrl is required in MetaAdapterConfig to host images for Instagram publishing");
    }

    const mediaId = crypto.randomUUID();
    const extension = image.contentType === "image/png" ? "png" : "jpg";
    const filename = `${mediaId}.${extension}`;

    const fetchImpl = this.getFetch();
    const uploadUrl = `${this.config.mediaPublicBaseUrl.replace(/\/$/, "")}/${filename}`;

    const res = await fetchImpl(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": image.contentType,
      },
      body: image.bytes,
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => "");
      throw new Error(`Failed to upload image to hosting (${res.status}): ${errorText || res.statusText}`);
    }

    return uploadUrl;
  }

  async publishPost(input: MetaPublishPostInput): Promise<MetaPublishPostResult> {
    this.validateConfig();

    const igUserId = this.getIgUserId();

    let imageUrl: string | undefined;

    if (input.image) {
      imageUrl = await this.uploadImageToHosting(input.image);
    } else if (input.imageMediaId && this.config.mediaPublicBaseUrl) {
      const extension = input.imageMediaId.includes(".png") ? "png" : "jpg";
      imageUrl = `${this.config.mediaPublicBaseUrl.replace(/\/$/, "")}/${input.imageMediaId}.${extension}`;
    }

    const mediaContainer = await this.request<{ id: string }>(
      "POST",
      `/${igUserId}/media`,
      {
        image_url: imageUrl,
        caption: input.text,
        media_type: "IMAGE",
      },
    );

    const creationId = mediaContainer.id;

    const published = await this.request<{ id: string }>(
      "POST",
      `/${igUserId}/media_publish`,
      {
        creation_id: creationId,
      },
    );

    return {
      postId: published.id,
    };
  }
}

export function createMetaAdapter(config: MetaAdapterConfig): MetaAdapter {
  return new MetaAdapterImpl(config);
}