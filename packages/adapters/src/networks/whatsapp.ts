import { GRAPH_BASE_URL, GRAPH_VERSION } from "./facebook.js";
import { postJson } from "./http.js";

export type WhatsAppConfig = {
  phoneNumberId: string;
  accessToken: string;
  fetchFn?: typeof fetch;
  baseUrl?: string;
};

/**
 * Envía un mensaje de texto con la WhatsApp Business Cloud API (la oficial de
 * Meta). WhatsApp solo deja mandar texto libre dentro de las 24 horas desde el
 * último mensaje de esa persona; fuera de esa ventana la API responde error y
 * la acción queda fallida (no se simula el envío).
 */
export function createWhatsAppPublisher(config: WhatsAppConfig) {
  const fetchFn = config.fetchFn ?? fetch;
  const url = `${(config.baseUrl ?? GRAPH_BASE_URL).replace(/\/+$/, "")}/${GRAPH_VERSION}/${encodeURIComponent(config.phoneNumberId)}/messages`;
  return {
    async send(input: { to: string; text: string }): Promise<{ externalId: string }> {
      const res = await postJson<{ messages?: { id: string }[] }>(
        "WhatsApp",
        fetchFn,
        url,
        { messaging_product: "whatsapp", recipient_type: "individual", to: input.to, type: "text", text: { preview_url: false, body: input.text } },
        config.accessToken,
      );
      const id = res.messages?.[0]?.id;
      if (!id) throw new Error("WhatsApp no devolvió el id del mensaje");
      return { externalId: id };
    },
  };
}
