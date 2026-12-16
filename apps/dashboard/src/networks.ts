import type { Action, AppConfig, SocialNetwork } from "./api";

/** Nombre de cada red en el panel. */
export const NETWORK_LABEL: Record<SocialNetwork, string> = {
  linkedin: "LinkedIn",
  facebook: "Facebook",
  instagram: "Instagram",
  tiktok: "TikTok",
  whatsapp: "WhatsApp",
};

export const POST_NETWORKS = ["linkedin", "facebook", "instagram", "tiktok"] as const;
export type PostNetwork = (typeof POST_NETWORKS)[number];

/** Largo máximo del texto por red (el servidor aplica el mismo límite). */
export const TEXT_LIMIT: Record<SocialNetwork, number> = {
  linkedin: 3000,
  facebook: 5000,
  instagram: 2200,
  tiktok: 2200,
  whatsapp: 4096,
};

/** Red de una acción; las acciones anteriores a la Fase 6 son de LinkedIn. */
export function networkOf(action: Pick<Action, "network">): SocialNetwork {
  return action.network ?? "linkedin";
}

/** Si la red tiene credenciales para publicar lo aprobado. */
export function networkReady(config: AppConfig | null, network: SocialNetwork): boolean {
  if (!config) return false;
  return network === "linkedin" ? config.publishingEnabled : Boolean(config.networks?.[network]);
}

/** Qué pide cada red además del texto, para avisarlo antes de enviar. */
export function mediaHint(network: PostNetwork): string | undefined {
  if (network === "instagram") return "Instagram necesita una imagen.";
  if (network === "tiktok") return "TikTok necesita un video.";
  return undefined;
}

/** Cómo se lee cada cupo diario. */
export const QUOTA_LABEL: Record<string, string> = {
  publish_post: "Publicaciones en LinkedIn",
  message_reply: "Respuestas a mensajes",
  profile_update: "Cambios de perfil",
  facebook_post: "Publicaciones en Facebook",
  instagram_post: "Publicaciones en Instagram",
  tiktok_post: "Videos en TikTok",
  whatsapp_message: "Mensajes de WhatsApp",
};
