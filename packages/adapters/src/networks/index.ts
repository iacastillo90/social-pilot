import { expiryFrom, type CredentialsStore, type MessagePayload, type NetworkPublisher, type PostVisibility, type SocialNetwork } from "@social-pilot/core";

import { createBlueskyPublisher } from "./bluesky.js";
import { createFacebookPublisher } from "./facebook.js";
import { createInstagramPublisher } from "./instagram.js";
import { createTelegramChannelPublisher } from "./telegram.js";
import { createTikTokPublisher, TIKTOK_PRIVACY, type TikTokPrivacy } from "./tiktok.js";
import { createWhatsAppPublisher } from "./whatsapp.js";

export * from "./bluesky.js";
export * from "./facebook.js";
export * from "./http.js";
export * from "./image-privacy.js";
export * from "./instagram.js";
export * from "./telegram.js";
export * from "./tiktok.js";
export * from "./whatsapp.js";

/** Acceso a los archivos subidos desde el dashboard (lo da la API, que tiene el almacén). */
export interface MediaAccess {
  read(id: string): Promise<{ bytes: Uint8Array; contentType: string; kind: string }>;
  /** URL pública y temporal del archivo (Instagram la descarga). undefined si no hay URL pública. */
  publicUrl?(id: string): Promise<string | undefined> | string | undefined;
}

type StoredPost = { text: string; visibility: PostVisibility; imageMediaId?: string; videoMediaId?: string };

const IMAGE_TYPES = ["image/jpeg", "image/png"];

export type NetworkResolverOptions = {
  credentials: CredentialsStore;
  env?: NodeJS.ProcessEnv;
  media?: MediaAccess | undefined;
  fetchFn?: typeof fetch;
  /** Solo tests: URLs base de las APIs. */
  baseUrls?: { graph?: string; tiktok?: string; telegram?: string; bluesky?: string };
  /** Solo tests: espera entre consultas de Instagram. */
  instagramPollMs?: number;
};

function pick(stored: string | undefined, env: string | undefined): string | undefined {
  const value = stored?.trim() || env?.trim();
  return value || undefined;
}

async function readImage(media: MediaAccess | undefined, id: string | undefined) {
  if (!id) return undefined;
  if (!media) throw new Error("This post has an image but no media store is available here. Execute it from the dashboard.");
  const file = await media.read(id);
  if (file.kind !== "post_image" || !IMAGE_TYPES.includes(file.contentType)) {
    throw new Error("The referenced media is not a JPEG or PNG post image");
  }
  return { bytes: file.bytes, contentType: file.contentType };
}

/**
 * Arma el publicador de cada red con las credenciales guardadas en el dashboard
 * (o las variables de entorno). Devuelve undefined si la red no está conectada:
 * así ejecutar falla con un error visible y nunca se simula una publicación.
 */
export function createNetworkPublisherResolver(options: NetworkResolverOptions) {
  const env = options.env ?? process.env;
  const fetchFn = options.fetchFn ?? fetch;
  const graph = options.baseUrls?.graph ? { baseUrl: options.baseUrls.graph } : {};

  return async (network: Exclude<SocialNetwork, "linkedin">): Promise<NetworkPublisher | undefined> => {
    const stored = (await options.credentials.read()).networks[network] ?? {};

    if (network === "facebook") {
      const pageId = pick(stored.pageId, env.FACEBOOK_PAGE_ID);
      const pageAccessToken = pick(stored.pageAccessToken, env.FACEBOOK_PAGE_ACCESS_TOKEN);
      if (!pageId || !pageAccessToken) return undefined;
      const fb = createFacebookPublisher({ pageId, pageAccessToken, fetchFn, ...graph });
      return {
        async publish(payload) {
          const post = payload as StoredPost;
          const image = await readImage(options.media, post.imageMediaId);
          return fb.publish({ text: post.text, ...(image ? { image } : {}) });
        },
      };
    }

    if (network === "instagram") {
      const igUserId = pick(stored.igUserId, env.INSTAGRAM_USER_ID);
      const accessToken = pick(stored.accessToken, env.INSTAGRAM_ACCESS_TOKEN);
      if (!igUserId || !accessToken) return undefined;
      const ig = createInstagramPublisher({
        igUserId,
        accessToken,
        fetchFn,
        ...graph,
        ...(options.instagramPollMs !== undefined ? { pollMs: options.instagramPollMs } : {}),
      });
      return {
        async publish(payload) {
          const post = payload as StoredPost;
          if (!post.imageMediaId) throw new Error("Instagram needs an image");
          await readImage(options.media, post.imageMediaId); // valida tipo antes de exponerla
          const imageUrl = await options.media?.publicUrl?.(post.imageMediaId);
          if (!imageUrl) {
            throw new Error("Instagram downloads the image from a public URL. Set PUBLIC_URL to an address reachable from the internet.");
          }
          return ig.publish({ text: post.text, imageUrl });
        },
      };
    }

    if (network === "tiktok") {
      const accessToken = pick(stored.accessToken, env.TIKTOK_ACCESS_TOKEN);
      if (!accessToken) return undefined;
      const tiktok = createTikTokPublisher({
        accessToken,
        refreshToken: pick(stored.refreshToken, env.TIKTOK_REFRESH_TOKEN),
        clientKey: pick(stored.clientKey, env.TIKTOK_CLIENT_KEY),
        clientSecret: pick(stored.clientSecret, env.TIKTOK_CLIENT_SECRET),
        fetchFn,
        ...(options.baseUrls?.tiktok ? { baseUrl: options.baseUrls.tiktok } : {}),
        onTokenRefresh: async (tokens) => {
          // En TikTok la fecha que importa es la del refresh token: el de acceso dura un día y se renueva solo.
          const tokenExpiresAt = expiryFrom(Date.now(), tokens.refreshExpiresIn);
          await options.credentials.updateNetwork("tiktok", {
            accessToken: tokens.accessToken,
            ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
            ...(tokenExpiresAt ? { tokenExpiresAt } : {}),
          });
        },
      });
      return {
        checkDelivery: tiktok.checkDelivery,
        async publish(payload) {
          const post = payload as StoredPost;
          if (!post.videoMediaId) throw new Error("TikTok needs a video");
          if (!options.media) throw new Error("This post has a video but no media store is available here. Execute it from the dashboard.");
          const file = await options.media.read(post.videoMediaId);
          if (file.kind !== "post_video") throw new Error("The referenced media is not a post video");
          // Público pide "Todos"; "Contactos" se publica solo para amigos que se siguen mutuamente.
          // TIKTOK_PRIVACY=SELF_ONLY sirve mientras TikTok no audite la app.
          const forced = TIKTOK_PRIVACY.find((p) => p === env.TIKTOK_PRIVACY);
          const privacy: TikTokPrivacy = forced ?? (post.visibility === "PUBLIC" ? "PUBLIC_TO_EVERYONE" : "MUTUAL_FOLLOW_FRIENDS");
          return tiktok.publish({ text: post.text, privacy, video: { bytes: file.bytes, contentType: file.contentType } });
        },
      };
    }

    if (network === "telegram") {
      // El canal es obligatorio: con el token solo, el bot conversa y aprueba, pero no publica.
      const channelId = pick(stored.channelId, env.TELEGRAM_CHANNEL_ID);
      const botToken = pick(stored.botToken, env.TELEGRAM_BOT_TOKEN);
      if (!channelId || !botToken) return undefined;
      const telegram = createTelegramChannelPublisher({
        channelId,
        botToken,
        fetchFn,
        ...(options.baseUrls?.telegram ? { baseUrl: options.baseUrls.telegram } : {}),
      });
      return {
        async publish(payload) {
          const post = payload as StoredPost;
          const image = await readImage(options.media, post.imageMediaId);
          return telegram.publish({ text: post.text, ...(image ? { image } : {}) });
        },
      };
    }

    if (network === "bluesky") {
      const handle = pick(stored.handle, env.BLUESKY_HANDLE)?.replace(/^@/, "");
      const appPassword = pick(stored.appPassword, env.BLUESKY_APP_PASSWORD);
      if (!handle || !appPassword) return undefined;
      const bluesky = createBlueskyPublisher({
        handle,
        appPassword,
        fetchFn,
        ...(options.baseUrls?.bluesky ? { baseUrl: options.baseUrls.bluesky } : {}),
      });
      return {
        async publish(payload) {
          const post = payload as StoredPost;
          const image = await readImage(options.media, post.imageMediaId);
          return bluesky.publish({ text: post.text, ...(image ? { image } : {}) });
        },
      };
    }

    // WhatsApp: siempre por la Cloud API oficial.
    const phoneNumberId = pick(stored.phoneNumberId, env.WHATSAPP_PHONE_NUMBER_ID);
    const accessToken = pick(stored.accessToken, env.WHATSAPP_ACCESS_TOKEN);
    if (!phoneNumberId || !accessToken) return undefined;
    const wa = createWhatsAppPublisher({ phoneNumberId, accessToken, fetchFn, ...graph });
    return {
      async publish(payload) {
        const message = payload as MessagePayload;
        if (message.network !== "whatsapp") throw new Error("Not a WhatsApp message");
        return wa.send({ to: message.to, text: message.text, ...(message.template ? { template: message.template } : {}) });
      },
    };
  };
}
