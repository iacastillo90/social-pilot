import { sendFinal } from "../networks/http.js";
import type { OfficialApiAdapter, PublishPostInput, PublishPostResult } from "../interfaces.js";

/**
 * Versión de la API de Marketing de LinkedIn en formato YYYYMM. LinkedIn exige
 * la cabecera `Linkedin-Version` en cada request y no aplica una por defecto.
 * 202611 es la última versión documentada; se puede sobreescribir con
 * `LINKEDIN_API_VERSION`. Cada versión se soporta al menos un año.
 */
/** Tokens nuevos tras renovar; las duraciones van en segundos. */
export type RefreshedTokens = { accessToken: string; refreshToken?: string; expiresIn?: number; refreshExpiresIn?: number };

export const DEFAULT_LINKEDIN_API_VERSION = "202611";

export type OfficialApiConfig = {
  accessToken: string;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
  tokenUrl?: string;
  baseUrl?: string;
  authorUrn?: string;
  /** Versión de la API (YYYYMM). Default: LINKEDIN_API_VERSION o 202611. */
  apiVersion?: string;
  fetchFn?: typeof fetch;
  backoffDelayMs?: number;
  /** Se llama cuando el token se renovó, para persistir el nuevo par. */
  /** `expiresIn` y `refreshExpiresIn` en segundos, si el proveedor los da. */
  onTokenRefresh?: (tokens: RefreshedTokens) => Promise<void> | void;
};

export class OfficialApiAdapterImpl implements OfficialApiAdapter {
  private accessToken: string;
  private refreshToken?: string;

  constructor(private readonly config: OfficialApiConfig) {
    this.accessToken = config.accessToken;
    const refreshToken = config.refreshToken ?? process.env.LINKEDIN_REFRESH_TOKEN;
    if (refreshToken) {
      this.refreshToken = refreshToken;
    }
  }

  private validateConfig(): void {
    const token = this.accessToken || process.env.LINKEDIN_ACCESS_TOKEN;
    if (!token || token.trim() === "") {
      throw new Error("Missing or empty OAuth access token. Set LINKEDIN_ACCESS_TOKEN environment variable.");
    }
  }

  /** LinkedIn exige YYYYMM; falla visible si la versión configurada no cumple. */
  private resolveApiVersion(): string {
    const version = this.config.apiVersion ?? process.env.LINKEDIN_API_VERSION ?? DEFAULT_LINKEDIN_API_VERSION;
    if (!/^\d{6}$/.test(version)) {
      throw new Error(`Invalid LinkedIn API version "${version}": expected YYYYMM (e.g. 202611).`);
    }
    return version;
  }

  private async refreshAccessToken(fetchImpl: typeof fetch): Promise<string> {
    const refreshToken = this.refreshToken;
    const clientId = this.config.clientId ?? process.env.LINKEDIN_CLIENT_ID;
    const clientSecret = this.config.clientSecret ?? process.env.LINKEDIN_CLIENT_SECRET;
    const tokenUrl = this.config.tokenUrl ?? "https://www.linkedin.com/oauth/v2/accessToken";

    if (!refreshToken || !clientId || !clientSecret) {
      throw new Error("Missing refreshToken, clientId, or clientSecret.");
    }

    const params = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    });

    const res = await fetchImpl(tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => "");
      throw new Error(`LinkedIn token refresh failed (${res.status}): ${errorText || res.statusText}`);
    }

    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      refresh_token_expires_in?: number;
    };
    if (!data.access_token) {
      throw new Error("Invalid token response payload.");
    }

    this.accessToken = data.access_token;
    if (data.refresh_token) {
      this.refreshToken = data.refresh_token;
    }

    await this.config.onTokenRefresh?.({
      accessToken: this.accessToken,
      ...(this.refreshToken ? { refreshToken: this.refreshToken } : {}),
      ...(typeof data.expires_in === "number" ? { expiresIn: data.expires_in } : {}),
      ...(typeof data.refresh_token_expires_in === "number" ? { refreshExpiresIn: data.refresh_token_expires_in } : {}),
    });

    return this.accessToken;
  }

  private resolvedAuthorUrn?: string;

  /**
   * URN del autor. Usa LINKEDIN_AUTHOR_URN si está configurado; si no, lo obtiene
   * de /v2/userinfo (OpenID Connect, scopes openid + profile) como
   * urn:li:person:{sub}. Nunca inventa un URN: si no se puede resolver, falla.
   */
  private async resolveAuthorUrn(fetchImpl: typeof fetch, baseUrl: string): Promise<string> {
    const configured = this.config.authorUrn ?? process.env.LINKEDIN_AUTHOR_URN;
    if (configured) {
      return configured;
    }
    if (this.resolvedAuthorUrn) {
      return this.resolvedAuthorUrn;
    }
    const res = await fetchImpl(`${baseUrl}/v2/userinfo`, {
      method: "GET",
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });
    if (!res.ok) {
      throw new Error(
        `Cannot resolve author URN (userinfo ${res.status}). Set LINKEDIN_AUTHOR_URN or grant the openid and profile scopes.`,
      );
    }
    const data = (await res.json().catch(() => ({}))) as { sub?: unknown };
    if (typeof data.sub !== "string" || data.sub.trim() === "") {
      throw new Error("Cannot resolve author URN: userinfo response has no sub. Set LINKEDIN_AUTHOR_URN.");
    }
    this.resolvedAuthorUrn = `urn:li:person:${data.sub}`;
    return this.resolvedAuthorUrn;
  }

  /** Texto de error de una respuesta fallida, sin exponer el body crudo en logs. */
  private async errorText(res: Response): Promise<string> {
    try {
      const errData = (await res.json()) as {
        message?: string;
        errorDetailType?: string;
        serviceErrorCode?: number;
        code?: string;
      };
      if (errData.message) {
        const detail = errData.serviceErrorCode ?? errData.code ?? errData.errorDetailType;
        return detail !== undefined ? `${errData.message} (${String(detail)})` : errData.message;
      }
    } catch {
      const text = await res.text().catch(() => "");
      if (text) return text;
    }
    return res.statusText;
  }

  /**
   * Images API: initializeUpload → PUT de los bytes → URN `urn:li:image:…`.
   * No hay paso de finalize; la publicación puede referenciar el URN de inmediato.
   * La API solo acepta JPEG, PNG o GIF; el llamador valida el tipo antes.
   */
  private async uploadImage(
    fetchImpl: typeof fetch,
    baseUrl: string,
    apiVersion: string,
    author: string,
    image: NonNullable<PublishPostInput["image"]>,
  ): Promise<string> {
    let attempts = 0;
    const maxRetries = 2;

    while (attempts < maxRetries) {
      attempts++;
      const res = await fetchImpl(`${baseUrl}/rest/images?action=initializeUpload`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "Content-Type": "application/json",
          "X-Restli-Protocol-Version": "2.0.0",
          "Linkedin-Version": apiVersion,
        },
        body: JSON.stringify({ initializeUploadRequest: { owner: author } }),
      });

      if (res.status === 401 && attempts === 1) {
        await this.refreshAccessToken(fetchImpl);
        continue;
      }
      if (!res.ok) {
        throw new Error(`LinkedIn Images API error (${res.status}): ${await this.errorText(res)}`);
      }

      const data = (await res.json().catch(() => ({}))) as { value?: { uploadUrl?: unknown; image?: unknown } };
      const uploadUrl = data.value?.uploadUrl;
      const imageUrn = data.value?.image;
      if (typeof uploadUrl !== "string" || typeof imageUrn !== "string") {
        throw new Error("Invalid LinkedIn Images initializeUpload response: missing uploadUrl or image URN.");
      }

      const upload = await fetchImpl(uploadUrl, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "Content-Type": image.contentType,
        },
        body: image.bytes,
      });
      if (!upload.ok) {
        throw new Error(`LinkedIn image upload failed (${upload.status}): ${await this.errorText(upload)}`);
      }
      return imageUrn;
    }

    throw new Error("LinkedIn Images API request failed after retries");
  }

  async publishPost(input: PublishPostInput): Promise<PublishPostResult> {
    this.validateConfig();
    if (input.imageMediaId && !input.image) {
      throw new Error(
        "This post references a stored image but no image bytes were provided. Execute it from the dashboard, which resolves the media store.",
      );
    }
    const apiVersion = this.resolveApiVersion();

    const fetchImpl = this.config.fetchFn ?? globalThis.fetch;
    const baseUrl = (this.config.baseUrl ?? "https://api.linkedin.com").replace(/\/+$/, "");
    const postsUrl = `${baseUrl}/rest/posts`;
    const author = await this.resolveAuthorUrn(fetchImpl, baseUrl);
    const imageUrn = input.image
      ? await this.uploadImage(fetchImpl, baseUrl, apiVersion, author, input.image)
      : undefined;

    const postPayload = {
      author,
      commentary: input.text,
      visibility: input.visibility,
      distribution: {
        feedDistribution: "MAIN_FEED",
        targetEntities: [],
        thirdPartyDistributionChannels: [],
      },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
      ...(imageUrn
        ? {
            content: {
              media: {
                id: imageUrn,
                ...(input.image?.altText ? { altText: input.image.altText } : {}),
              },
            },
          }
        : {}),
    };

    let attempts = 0;
    const maxRetries = 2;

    while (attempts < maxRetries) {
      attempts++;

      const res = await sendFinal("LinkedIn", () =>
        fetchImpl(postsUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.accessToken}`,
            "Content-Type": "application/json",
            "X-Restli-Protocol-Version": "2.0.0",
            "Linkedin-Version": apiVersion,
          },
          body: JSON.stringify(postPayload),
        }),
      );

      if (res.status === 401 && attempts === 1) {
        try {
          await this.refreshAccessToken(fetchImpl);
          continue;
        } catch (refreshErr) {
          const msg = refreshErr instanceof Error ? refreshErr.message : String(refreshErr);
          throw new Error(`LinkedIn API error (401): ${msg}`);
        }
      }

      if ((res.status === 429 || res.status === 409) && attempts < maxRetries) {
        const delay = this.config.backoffDelayMs ?? 1000;
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }

      if (!res.ok) {
        throw new Error(`LinkedIn API error (${res.status}): ${await this.errorText(res)}`);
      }

      const postUrn =
        res.headers.get("x-restli-id") ||
        res.headers.get("location") ||
        await (async () => {
          try {
            const data = (await res.json()) as { id?: string; urn?: string };
            return data.id || data.urn || "";
          } catch {
            return "";
          }
        })() ||
        "urn:li:share:unknown";

      return { postUrn };
    }

    throw new Error("LinkedIn API request failed after retries");
  }
}
