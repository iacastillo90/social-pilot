export type MetaPostVisibility = "PUBLIC" | "CONNECTIONS";

export type MetaPublishPostImage = {
  bytes: Uint8Array;
  contentType: string;
  altText?: string;
};

export type MetaPublishPostInput = {
  text: string;
  visibility: MetaPostVisibility;
  image?: MetaPublishPostImage;
  imageMediaId?: string;
};

export type MetaPublishPostResult = {
  postId: string;
  permalink?: string;
};

export interface MetaAdapterConfig {
  accessToken: string;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
  igUserId?: string;
  baseUrl?: string;
  /** URL base pública para servir medios (ej: https://mi-dominio.com/api/media). */
  mediaPublicBaseUrl?: string;
  fetchFn?: typeof fetch;
  backoffDelayMs?: number;
  onTokenRefresh?: (tokens: { accessToken: string; refreshToken?: string }) => Promise<void> | void;
}

export interface MetaAdapter {
  publishPost(input: MetaPublishPostInput): Promise<MetaPublishPostResult>;
}