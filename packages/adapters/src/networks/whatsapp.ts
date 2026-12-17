import { GRAPH_BASE_URL, GRAPH_VERSION } from "./facebook.js";
import { NetworkApiError, postJson } from "./http.js";

export type WhatsAppConfig = {
  phoneNumberId: string;
  accessToken: string;
  fetchFn?: typeof fetch;
  baseUrl?: string;
};

export type WhatsAppTemplateMessage = { name: string; language: string; params: string[] };

/** Códigos de la Cloud API que tienen una explicación en una frase. */
const OUTSIDE_WINDOW = 131047;
const TEMPLATE_ERRORS = new Set([132000, 132001, 132005, 132007, 132012, 132015, 132016]);

/**
 * Envía un mensaje con la WhatsApp Business Cloud API (la oficial de Meta). El
 * texto libre solo se puede mandar dentro de las 24 horas desde el último
 * mensaje de esa persona; fuera de esa ventana hace falta una plantilla aprobada
 * en WhatsApp Manager. Si falla, la acción queda fallida con un error que dice
 * qué hacer (no se simula el envío).
 */
export function createWhatsAppPublisher(config: WhatsAppConfig) {
  const fetchFn = config.fetchFn ?? fetch;
  const url = `${(config.baseUrl ?? GRAPH_BASE_URL).replace(/\/+$/, "")}/${GRAPH_VERSION}/${encodeURIComponent(config.phoneNumberId)}/messages`;
  return {
    async send(input: { to: string; text: string; template?: WhatsAppTemplateMessage }): Promise<{ externalId: string }> {
      const content = input.template
        ? { type: "template", template: templateBody(input.template) }
        : { type: "text", text: { preview_url: false, body: input.text } };
      let res: { messages?: { id: string }[] };
      try {
        res = await postJson("WhatsApp", fetchFn, url, { messaging_product: "whatsapp", recipient_type: "individual", to: input.to, ...content }, config.accessToken);
      } catch (error) {
        throw explain(error, input.template);
      }
      const id = res.messages?.[0]?.id;
      if (!id) throw new Error("WhatsApp no devolvió el id del mensaje");
      return { externalId: id };
    },
  };
}

function templateBody(template: WhatsAppTemplateMessage) {
  return {
    name: template.name,
    language: { code: template.language },
    ...(template.params.length
      ? { components: [{ type: "body", parameters: template.params.map((text) => ({ type: "text", text })) }] }
      : {}),
  };
}

/** Traduce los errores que la persona puede arreglar; el resto pasa tal cual. */
function explain(error: unknown, template: WhatsAppTemplateMessage | undefined): unknown {
  if (!(error instanceof NetworkApiError)) return error;
  const code = Number(error.code);
  if (!template && code === OUTSIDE_WINDOW) {
    return new NetworkApiError(
      "WhatsApp",
      error.status,
      "pasaron más de 24 horas desde el último mensaje de esta persona y WhatsApp ya no deja mandar texto libre. Redacta el mensaje con una plantilla aprobada en WhatsApp Manager.",
      error.code,
    );
  }
  if (template && TEMPLATE_ERRORS.has(code)) {
    return new NetworkApiError(
      "WhatsApp",
      error.status,
      `la plantilla ${template.name} (${template.language}) no se pudo usar: revisa en WhatsApp Manager que esté aprobada en ese idioma y que lleve ${template.params.length} valores. Detalle: ${error.detail}`,
      error.code,
    );
  }
  return error;
}
