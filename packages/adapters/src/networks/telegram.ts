import { NetworkApiError, readFinal, sendFinal } from "./http.js";

export const TELEGRAM_API_URL = "https://api.telegram.org";

/** La Bot API no recibe fotos más grandes; el panel deja subir hasta 20 MB. */
export const TELEGRAM_MAX_PHOTO_BYTES = 10 * 1024 * 1024;

export type TelegramChannelConfig = {
  botToken: string;
  /** `@canal` si es público, o el id numérico (`-100…`) si es privado. */
  channelId: string;
  fetchFn?: typeof fetch;
  baseUrl?: string;
};

export type TelegramPostInput = { text: string; image?: { bytes: Uint8Array; contentType: string } };

type TelegramReply = { ok?: boolean; error_code?: number; description?: string; result?: { message_id?: number; chat?: { id?: number; username?: string } } };

/** Qué hacer ante los rechazos más comunes de un canal. */
function explain(status: number, description: string): string {
  if (status === 401 || status === 404) return `${description}. Revisa el token del bot en Ajustes > Conexiones`;
  if (/chat not found/i.test(description)) return `${description}. Revisa el canal (@nombre o -100…) y que el bot esté agregado`;
  if (status === 403 || /administrator|not enough rights/i.test(description)) {
    return `${description}. El bot tiene que ser administrador del canal con permiso para publicar mensajes`;
  }
  return description;
}

/** `@canal` o `-100…`. Un id de usuario o de grupo común no vale: aquí se publica, no se escribe a una persona. */
export function isTelegramChannelId(value: string): boolean {
  return /^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(value) || /^-100\d{5,15}$/.test(value);
}

function linkTo(chat: { id?: number; username?: string } | undefined, messageId: number): string | undefined {
  if (chat?.username) return `https://t.me/${chat.username}/${messageId}`;
  const internal = /^-100(\d+)$/.exec(String(chat?.id ?? ""))?.[1];
  return internal ? `https://t.me/c/${internal}/${messageId}` : undefined;
}

/**
 * Publica en un canal de Telegram con la Bot API: texto con `sendMessage` o foto
 * con texto con `sendPhoto` (sube los bytes, sin URL pública). Va como texto plano,
 * sin `parse_mode`: sale exactamente lo que se aprobó.
 *
 * El token va en la URL, así que ningún error incluye la dirección.
 */
export function createTelegramChannelPublisher(config: TelegramChannelConfig) {
  const fetchFn = config.fetchFn ?? fetch;
  const base = `${(config.baseUrl ?? TELEGRAM_API_URL).replace(/\/+$/, "")}/bot${config.botToken}`;
  return {
    async publish(input: TelegramPostInput): Promise<{ externalId: string; url?: string }> {
      if (!isTelegramChannelId(config.channelId)) {
        throw new Error("El canal de Telegram va como @nombre o como id -100…: revísalo en Ajustes > Conexiones");
      }
      // Se revisa antes de armar la URL: un token mal copiado haría que el error de fetch la mostrara.
      if (!/^\d+:[\w-]+$/.test(config.botToken)) {
        throw new Error("El token del bot de Telegram no tiene la forma <número>:<clave> que da @BotFather");
      }
      if (input.image && input.image.bytes.byteLength > TELEGRAM_MAX_PHOTO_BYTES) {
        throw new Error("Telegram admite fotos de hasta 10 MB: usa una más liviana");
      }
      const form = new FormData();
      form.set("chat_id", config.channelId);
      if (input.image) {
        form.set("caption", input.text);
        form.set("photo", new Blob([input.image.bytes], { type: input.image.contentType }), input.image.contentType === "image/png" ? "foto.png" : "foto.jpg");
      } else {
        form.set("text", input.text);
      }
      const res = await sendFinal("Telegram", () => fetchFn(`${base}/${input.image ? "sendPhoto" : "sendMessage"}`, { method: "POST", body: form }));
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as TelegramReply;
        throw new NetworkApiError("Telegram", res.status, explain(res.status, body.description ?? "sin detalle"), body.error_code);
      }
      const body = await readFinal<TelegramReply>("Telegram", res);
      const messageId = body.result?.message_id;
      // Telegram dijo que sí: sin id no se puede enlazar, pero salió y no hay que repetirlo.
      if (messageId === undefined) return { externalId: "sin-id" };
      const url = linkTo(body.result?.chat, messageId);
      return { externalId: String(messageId), ...(url ? { url } : {}) };
    },
  };
}
