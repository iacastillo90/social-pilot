export type TikTokPostVisibility = "MUTUAL_FOLLOW_FRIENDS" | "EVERYONE" | "SELF_ONLY";

export type TikTokPublishVideoInput = {
  title: string;
  visibility: TikTokPostVisibility;
  disableDuet?: boolean;
  disableComment?: boolean;
  disableStitch?: boolean;
  videoCoverTimestampMs?: number;
  /** Solo para videos: archivo de video. */
  video: {
    bytes: Uint8Array;
    contentType: string; // video/mp4, video/quicktime, video/webm
  };
};

export type TikTokPublishVideoResult = {
  publishId: string;
};

export interface TikTokAdapterConfig {
  accessToken: string;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
  backoffDelayMs?: number;
  onTokenRefresh?: (tokens: { accessToken: string; refreshToken?: string }) => Promise<void> | void;
}

export interface TikTokAdapter {
  publishVideo(input: TikTokPublishVideoInput): Promise<TikTokPublishVideoResult>;
}