import { errorDetail, NetworkApiError, sendFinal } from "./http.js";

export const TIKTOK_BASE_URL = "https://open.tiktokapis.com";

export const TIKTOK_PRIVACY = ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"] as const;
export type TikTokPrivacy = (typeof TIKTOK_PRIVACY)[number];

export type TikTokConfig = {
  accessToken: string;
  refreshToken?: string | undefined;
  clientKey?: string | undefined;
  clientSecret?: string | undefined;
  fetchFn?: typeof fetch;
  baseUrl?: string;
  /** Se llama cuando el token se renueva, para guardarlo. */
  /** `refreshExpiresIn` en segundos: cuánto dura el refresh token nuevo. */
  onTokenRefresh?: (tokens: { accessToken: string; refreshToken?: string; refreshExpiresIn?: number }) => Promise<void> | void;
};

/** Hasta 64 MB TikTok acepta el video en un solo trozo. */
const SINGLE_CHUNK_MAX = 64 * 1024 * 1024;

/**
 * Sube un video con la Content Posting API (Direct Post). Una app que TikTok
 * todavía no auditó solo puede publicar en privado (`SELF_ONLY`).
 */
export function createTikTokPublisher(config: TikTokConfig) {
  const fetchFn = config.fetchFn ?? fetch;
  const base = (config.baseUrl ?? TIKTOK_BASE_URL).replace(/\/+$/, "");
  let accessToken = config.accessToken;
  let refreshToken = config.refreshToken;

  async function refresh(): Promise<boolean> {
    if (!refreshToken || !config.clientKey || !config.clientSecret) return false;
    const res = await fetchFn(`${base}/v2/oauth/token/`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_key: config.clientKey,
        client_secret: config.clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }).toString(),
    });
    if (!res.ok) throw new NetworkApiError("TikTok", res.status, await errorDetail(res));
    const body = (await res.json()) as { access_token?: string; refresh_token?: string; refresh_expires_in?: number };
    if (!body.access_token) throw new Error("TikTok no devolvió un token nuevo");
    accessToken = body.access_token;
    if (body.refresh_token) refreshToken = body.refresh_token;
    await config.onTokenRefresh?.({
      accessToken,
      ...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
      ...(typeof body.refresh_expires_in === "number" ? { refreshExpiresIn: body.refresh_expires_in } : {}),
    });
    return true;
  }

  async function init(body: unknown, retried = false): Promise<{ publish_id: string; upload_url: string }> {
    const res = await fetchFn(`${base}/v2/post/publish/video/init/`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify(body),
    });
    if (res.status === 401 && !retried && (await refresh())) return init(body, true);
    if (!res.ok) throw new NetworkApiError("TikTok", res.status, await errorDetail(res));
    const json = (await res.json()) as { data?: { publish_id?: string; upload_url?: string }; error?: { code?: string; message?: string } };
    if (json.error && json.error.code && json.error.code !== "ok") {
      throw new NetworkApiError("TikTok", 400, json.error.message || json.error.code);
    }
    if (!json.data?.publish_id || !json.data.upload_url) throw new Error("TikTok no devolvió dónde subir el video");
    return { publish_id: json.data.publish_id, upload_url: json.data.upload_url };
  }

  return {
    async publish(input: {
      text: string;
      privacy: TikTokPrivacy;
      video: { bytes: Uint8Array; contentType: string };
    }): Promise<{ externalId: string }> {
      const size = input.video.bytes.length;
      if (size === 0 || size > SINGLE_CHUNK_MAX) throw new Error("El video para TikTok tiene que pesar entre 1 byte y 64 MB");
      const { publish_id, upload_url } = await init({
        post_info: { title: input.text, privacy_level: input.privacy },
        source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: size, total_chunk_count: 1 },
      });
      const res = await sendFinal("TikTok", () =>
        fetchFn(upload_url, {
          method: "PUT",
          headers: { "Content-Type": input.video.contentType, "Content-Range": `bytes 0-${size - 1}/${size}` },
          body: input.video.bytes,
        }),
      );
      if (!res.ok) throw new NetworkApiError("TikTok", res.status, await errorDetail(res));
      return { externalId: publish_id };
    },
  };
}
