import type { OfficialApiAdapter, PublishPostInput, PublishPostResult } from "../interfaces.js";

export type OfficialApiConfig = {
  accessToken: string;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
  tokenUrl?: string;
  baseUrl?: string;
  authorUrn?: string;
  apiVersion?: string;
  fetchFn?: typeof fetch;
  backoffDelayMs?: number;
  /** Se llama cuando el token se renovó, para persistir el nuevo par. */
  onTokenRefresh?: (tokens: { accessToken: string; refreshToken?: string }) => Promise<void> | void;
};

export class OfficialApiAdapterImpl implements OfficialApiAdapter {
  private accessToken: string;
  private refreshToken?: string;

  constructor(private readonly config: OfficialApiConfig) {
    this.accessToken = config.accessToken;
    const refreshToken = config.refreshToken ?? process.env.LINKEDIN_REFRESH_TOKEN ?? process.env.REFRESH_TOKEN;
    if (refreshToken) {
      this.refreshToken = refreshToken;
    }
  }

  private validateConfig(): void {
    const token = this.accessToken || process.env.LINKEDIN_ACCESS_TOKEN || process.env.ACCESS_TOKEN;
    if (!token || token.trim() === "") {
      throw new Error("Missing or empty OAuth access token. Set ACCESS_TOKEN environment variable.");
    }
  }

  private async refreshAccessToken(fetchImpl: typeof fetch): Promise<string> {
    const refreshToken = this.refreshToken;
    const clientId = this.config.clientId ?? process.env.LINKEDIN_CLIENT_ID ?? process.env.CLIENT_ID;
    const clientSecret = this.config.clientSecret ?? process.env.LINKEDIN_CLIENT_SECRET ?? process.env.CLIENT_SECRET;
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

    const data = (await res.json()) as { access_token?: string; refresh_token?: string };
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

  async publishPost(input: PublishPostInput): Promise<PublishPostResult> {
    this.validateConfig();

    const fetchImpl = this.config.fetchFn ?? globalThis.fetch;
    const baseUrl = (this.config.baseUrl ?? "https://api.linkedin.com").replace(/\/+$/, "");
    const postsUrl = `${baseUrl}/v2/posts`;
    const author = await this.resolveAuthorUrn(fetchImpl, baseUrl);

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
    };

    let attempts = 0;
    const maxRetries = 2;

    while (attempts < maxRetries) {
      attempts++;

      const res = await fetchImpl(postsUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "Content-Type": "application/json",
          "X-Restli-Protocol-Version": "2.0.0",
        },
        body: JSON.stringify(postPayload),
      });

      if (res.status === 401 && attempts === 1) {
        try {
          await this.refreshAccessToken(fetchImpl);
          continue;
        } catch (refreshErr) {
          const msg = refreshErr instanceof Error ? refreshErr.message : String(refreshErr);
          throw new Error(`LinkedIn API error (401): ${msg}`);
        }
      }

      if (res.status === 429 && attempts < maxRetries) {
        const delay = this.config.backoffDelayMs ?? 1000;
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }

      if (!res.ok) {
        let errorMessage = res.statusText;
        try {
          const errData = (await res.json()) as { message?: string; errorDetailType?: string };
          if (errData.message) {
            errorMessage = errData.message;
          }
        } catch {
          const text = await res.text().catch(() => "");
          if (text) {
            errorMessage = text;
          }
        }
        throw new Error(`LinkedIn API error (${res.status}): ${errorMessage}`);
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
