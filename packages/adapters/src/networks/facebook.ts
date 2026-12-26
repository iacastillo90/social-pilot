import { errorDetail, NetworkApiError, postJsonFinal, readFinal, sendFinal } from "./http.js";

export const GRAPH_BASE_URL = "https://graph.facebook.com";
export const GRAPH_VERSION = "v21.0";

export type FacebookConfig = {
  pageId: string;
  pageAccessToken: string;
  fetchFn?: typeof fetch;
  baseUrl?: string;
};

export type FacebookPostInput = { text: string; image?: { bytes: Uint8Array; contentType: string } };

/**
 * Publica en una página de Facebook con la Graph API: texto en `/{page}/feed`,
 * o foto con texto en `/{page}/photos` (sube los bytes directo, sin URL pública).
 */
export function createFacebookPublisher(config: FacebookConfig) {
  const fetchFn = config.fetchFn ?? fetch;
  const base = `${(config.baseUrl ?? GRAPH_BASE_URL).replace(/\/+$/, "")}/${GRAPH_VERSION}/${encodeURIComponent(config.pageId)}`;
  return {
    async publish(input: FacebookPostInput): Promise<{ externalId: string; url: string }> {
      if (!input.image) {
        const res = await postJsonFinal<{ id: string }>("Facebook", fetchFn, `${base}/feed`, { message: input.text }, config.pageAccessToken);
        return { externalId: res.id, url: `https://www.facebook.com/${res.id}` };
      }
      const form = new FormData();
      form.set("caption", input.text);
      form.set("published", "true");
      form.set("source", new Blob([input.image.bytes], { type: input.image.contentType }), "image");
      const res = await sendFinal("Facebook", () =>
        fetchFn(`${base}/photos`, {
          method: "POST",
          headers: { Authorization: `Bearer ${config.pageAccessToken}` },
          body: form,
        }),
      );
      if (!res.ok) throw new NetworkApiError("Facebook", res.status, await errorDetail(res));
      const body = await readFinal<{ id: string; post_id?: string }>("Facebook", res);
      const id = body.post_id ?? body.id;
      return { externalId: id, url: `https://www.facebook.com/${id}` };
    },
  };
}
