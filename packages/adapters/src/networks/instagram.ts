import { GRAPH_BASE_URL, GRAPH_VERSION } from "./facebook.js";
import { errorDetail, NetworkApiError, postJson, postJsonFinal } from "./http.js";

export type InstagramConfig = {
  igUserId: string;
  accessToken: string;
  fetchFn?: typeof fetch;
  baseUrl?: string;
  /** Espera entre consultas del contenedor (tests: 0). */
  pollMs?: number;
  maxPolls?: number;
};

/**
 * Publica una imagen con texto en una cuenta profesional de Instagram. La Graph
 * API no recibe bytes: descarga la imagen desde `imageUrl`, que tiene que ser
 * pública (la API del dashboard firma una URL temporal).
 */
export function createInstagramPublisher(config: InstagramConfig) {
  const fetchFn = config.fetchFn ?? fetch;
  const root = `${(config.baseUrl ?? GRAPH_BASE_URL).replace(/\/+$/, "")}/${GRAPH_VERSION}`;
  const user = `${root}/${encodeURIComponent(config.igUserId)}`;
  const pollMs = config.pollMs ?? 2000;
  const maxPolls = config.maxPolls ?? 15;

  async function waitReady(containerId: string): Promise<void> {
    for (let i = 0; i < maxPolls; i++) {
      const res = await fetchFn(`${root}/${encodeURIComponent(containerId)}?fields=status_code`, {
        headers: { Authorization: `Bearer ${config.accessToken}` },
      });
      if (!res.ok) throw new NetworkApiError("Instagram", res.status, await errorDetail(res));
      const { status_code } = (await res.json()) as { status_code?: string };
      if (status_code === "FINISHED" || status_code === "PUBLISHED") return;
      if (status_code === "ERROR" || status_code === "EXPIRED") {
        throw new NetworkApiError("Instagram", 422, `el contenedor quedó en ${status_code} (¿la imagen es pública y JPEG?)`);
      }
      if (pollMs > 0) await new Promise((r) => setTimeout(r, pollMs));
    }
    throw new NetworkApiError("Instagram", 504, "la imagen no terminó de procesarse a tiempo");
  }

  return {
    async publish(input: { text: string; imageUrl: string }): Promise<{ externalId: string }> {
      const container = await postJson<{ id: string }>(
        "Instagram",
        fetchFn,
        `${user}/media`,
        { image_url: input.imageUrl, caption: input.text },
        config.accessToken,
      );
      await waitReady(container.id);
      const published = await postJsonFinal<{ id: string }>(
        "Instagram",
        fetchFn,
        `${user}/media_publish`,
        { creation_id: container.id },
        config.accessToken,
      );
      return { externalId: published.id };
    },
  };
}
