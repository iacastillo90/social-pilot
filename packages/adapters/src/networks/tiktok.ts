import type { DeliveryCheck } from "@social-pilot/core";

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

/** Por qué TikTok no publicó un video que ya había recibido, y qué se puede hacer. */
const FAIL_REASONS: Record<string, string> = {
  file_format_check_failed: "TikTok no acepta el formato del video",
  duration_check_failed: "El video no tiene la duración que permite TikTok",
  frame_rate_check_failed: "TikTok no acepta los cuadros por segundo del video",
  picture_size_check_failed: "TikTok no acepta el tamaño de imagen del video",
  internal: "TikTok tuvo un problema propio al procesar el video. Se puede volver a pedir más tarde",
  auth_removed: "Se quitó el permiso de la app en TikTok. Hay que conectarla de nuevo en Ajustes",
  spam_risk_too_many_posts: "TikTok no permite más publicaciones por hoy desde una app. Se puede publicar desde TikTok",
  spam_risk_user_banned_from_posting: "TikTok tiene bloqueada la cuenta para publicar",
  spam_risk_text: "TikTok marcó el texto como spam. Hay que cambiarlo antes de volver a pedirlo",
  spam_risk: "TikTok marcó la publicación como riesgosa",
};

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

  /** Consulta el estado de un video ya subido (`/v2/post/publish/status/fetch/`). */
  async function status(publishId: string, retried = false): Promise<DeliveryCheck> {
    const res = await fetchFn(`${base}/v2/post/publish/status/fetch/`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ publish_id: publishId }),
    });
    if (res.status === 401 && !retried && (await refresh())) return status(publishId, true);
    if (!res.ok) throw new NetworkApiError("TikTok", res.status, await errorDetail(res));
    const json = (await res.json()) as { data?: { status?: string; fail_reason?: string }; error?: { code?: string; message?: string } };
    if (json.error?.code && json.error.code !== "ok") throw new NetworkApiError("TikTok", 400, json.error.message || json.error.code);
    if (json.data?.status === "PUBLISH_COMPLETE") return { state: "published" };
    if (json.data?.status === "FAILED") {
      const code = json.data.fail_reason ?? "";
      return { state: "rejected", reason: FAIL_REASONS[code] ?? `TikTok rechazó el video${/^\w{1,60}$/.test(code) ? ` (${code})` : ""}` };
    }
    return { state: "processing" };
  }

  return {
    checkDelivery: (publishId: string) => status(publishId),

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
