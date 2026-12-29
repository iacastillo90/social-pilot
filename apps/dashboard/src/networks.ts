import type { Action, AppConfig, SocialNetwork } from "./api";

/** Nombre de cada red en el panel. */
export const NETWORK_LABEL: Record<SocialNetwork, string> = {
  linkedin: "LinkedIn",
  facebook: "Facebook",
  instagram: "Instagram",
  tiktok: "TikTok",
  telegram: "Telegram",
  bluesky: "Bluesky",
  whatsapp: "WhatsApp",
};

export const POST_NETWORKS = ["linkedin", "facebook", "instagram", "tiktok", "telegram", "bluesky"] as const;
export type PostNetwork = (typeof POST_NETWORKS)[number];

/** Largo máximo del texto por red (el servidor aplica el mismo límite). */
export const TEXT_LIMIT: Record<SocialNetwork, number> = {
  linkedin: 3000,
  facebook: 5000,
  instagram: 2200,
  tiktok: 2200,
  telegram: 4096,
  bluesky: 300,
  whatsapp: 4096,
};

/** Largo máximo de lo que se está escribiendo: Telegram admite menos con una foto. */
export function textLimit(network: SocialNetwork, hasImage: boolean): number {
  return network === "telegram" && hasImage ? 1024 : TEXT_LIMIT[network];
}

/** Red de una acción; las acciones anteriores a la Fase 6 son de LinkedIn. */
export function networkOf(action: Pick<Action, "network">): SocialNetwork {
  return action.network ?? "linkedin";
}

/** Llamada a la herramienta de un conector MCP (no es de ninguna red). */
export function isConnectorCall(action: Pick<Action, "type">): boolean {
  return action.type === "connector_call";
}

/** Dónde termina la acción: la red, o el nombre del conector. */
export function targetLabel(action: Pick<Action, "type" | "network" | "payload">): string {
  return isConnectorCall(action) ? (action.payload.connectorName ?? "Conector") : NETWORK_LABEL[networkOf(action)];
}

/** Lo que se aprueba, en texto: la publicación o el mensaje, o la herramienta y sus argumentos. */
/** Mensaje que espera un sí para salir por la sesión de WhatsApp Web de la persona. */
export function whatsAppWebCall(action: Pick<Action, "type" | "payload">): { to: string; contactName?: string; text: string } | undefined {
  const args = action.payload.args as { to?: unknown; contactName?: unknown; text?: unknown } | undefined;
  if (!isConnectorCall(action) || action.payload.tool !== "whatsapp_web_send" || typeof args?.to !== "string" || typeof args.text !== "string") return undefined;
  return { to: args.to, text: args.text, ...(typeof args.contactName === "string" ? { contactName: args.contactName } : {}) };
}

export function actionText(action: Pick<Action, "type" | "payload">): string {
  return isConnectorCall(action) ? (action.payload.summary ?? "") : action.payload.text;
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

/** Lo que se ejecutó pero la red todavía no confirmó como publicado (TikTok). */
export function deliveryLabel(action: Pick<Action, "status" | "delivery">): readonly [string, "info" | "warn"] | undefined {
  if (action.status !== "executed") return undefined;
  if (action.delivery?.state === "processing") return ["TikTok la está procesando", "info"];
  if (action.delivery?.state === "unknown") return ["TikTok no confirmó", "warn"];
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
  telegram_post: "Publicaciones en Telegram",
  bluesky_post: "Publicaciones en Bluesky",
  whatsapp_message: "Mensajes de WhatsApp",
};
