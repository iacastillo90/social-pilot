/**
 * Cupos diarios. `publish_post` es el de LinkedIn (el nombre quedó por
 * compatibilidad); cada otra red tiene el suyo.
 */
export const QUOTA_ACTIONS = [
  "publish_post",
  "message_reply",
  "profile_update",
  "facebook_post",
  "instagram_post",
  "tiktok_post",
  "telegram_post",
  "bluesky_post",
  "whatsapp_message",
] as const;

export type QuotaAction = (typeof QUOTA_ACTIONS)[number];

export const ACTION_TYPES = ["publish_post", "message_reply", "profile_update", "send_message", "connector_call"] as const;

export type ActionType = (typeof ACTION_TYPES)[number];

export const PENDING_ACTION_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "executing",
  "executed",
  "failed",
  "expired",
] as const;

export type PendingActionStatus = (typeof PENDING_ACTION_STATUSES)[number];

/** Redes donde se publica: cada una con su API oficial. */
export const POST_NETWORKS = ["linkedin", "facebook", "instagram", "tiktok", "telegram", "bluesky"] as const;
export type PostNetwork = (typeof POST_NETWORKS)[number];

/** Redes de mensajería (mensajes salientes a una persona). */
export const MESSAGE_NETWORKS = ["whatsapp"] as const;
export type MessageNetwork = (typeof MESSAGE_NETWORKS)[number];

export type SocialNetwork = PostNetwork | MessageNetwork;

const POST_QUOTA: Record<PostNetwork, QuotaAction> = {
  linkedin: "publish_post",
  facebook: "facebook_post",
  instagram: "instagram_post",
  tiktok: "tiktok_post",
  telegram: "telegram_post",
  bluesky: "bluesky_post",
};

/** Cupo que consume publicar en una red. */
export function postQuotaFor(network: PostNetwork): QuotaAction {
  return POST_QUOTA[network];
}

/**
 * Red de una acción de la cola (las publicaciones viejas, sin red, son de LinkedIn).
 * Una llamada a un conector no es de ninguna red: quien la muestre pregunta antes por `type`.
 */
export function networkOf(action: { type: ActionType; payload: unknown }): SocialNetwork {
  const network = (action.payload as { network?: unknown } | null)?.network;
  if (action.type === "send_message") return "whatsapp";
  return typeof network === "string" && (POST_NETWORKS as readonly string[]).includes(network)
    ? (network as PostNetwork)
    : "linkedin";
}
