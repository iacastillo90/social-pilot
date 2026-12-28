import { BLUESKY_MAX_IMAGE_BYTES } from "@social-pilot/core";

import { NetworkApiError, readFinal, sendFinal } from "./http.js";
import { stripImageMetadata } from "./image-privacy.js";

export const BLUESKY_URL = "https://bsky.social";

export type BlueskyConfig = {
  /** Usuario sin arroba, por ejemplo `ana.bsky.social`. */
  handle: string;
  /** Contraseña de aplicación, no la de la cuenta. */
  appPassword: string;
  fetchFn?: typeof fetch;
  baseUrl?: string;
};

export type BlueskyPostInput = { text: string; image?: { bytes: Uint8Array; contentType: string } };

type Session = { accessJwt?: string; did?: string; handle?: string };
type Facet = { index: { byteStart: number; byteEnd: number }; features: Array<Record<string, string>> };

const utf8Length = (text: string) => new TextEncoder().encode(text).length;

/**
 * Enlaces y hashtags del texto. Bluesky no los detecta solo: hay que marcar dónde
 * empiezan y terminan, en bytes UTF-8. El texto no cambia. Las menciones quedan
 * como texto, porque avisan a otra persona.
 */
export function blueskyFacets(text: string): Facet[] {
  const facets: Facet[] = [];
  const add = (start: number, value: string, feature: Record<string, string>) => {
    const byteStart = utf8Length(text.slice(0, start));
    facets.push({ index: { byteStart, byteEnd: byteStart + utf8Length(value) }, features: [feature] });
  };
  for (const match of text.matchAll(/(?<=^|[\s(])(?:https?:\/\/\S+|#[\p{L}\p{N}_]+)/gu)) {
    let value = match[0];
    if (value.startsWith("#")) {
      const tag = value.slice(1);
      if (!/^\d+$/.test(tag) && [...tag].length <= 64) add(match.index, value, { $type: "app.bsky.richtext.facet#tag", tag });
      continue;
    }
    // La puntuación que cierra la frase no es parte del enlace; un paréntesis, solo si se abrió adentro.
    for (;;) {
      const trimmed = value.replace(/[.,;:!?"'»”]+$/u, "");
      value = trimmed.endsWith(")") && trimmed.split(")").length > trimmed.split("(").length ? trimmed.slice(0, -1) : trimmed;
      if (value === trimmed) break;
    }
    if (URL.canParse(value)) add(match.index, value, { $type: "app.bsky.richtext.facet#link", uri: value });
  }
  return facets;
}

async function rejection(res: Response): Promise<NetworkApiError> {
  const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  let detail = body.message ?? body.error ?? "sin detalle";
  if (body.error === "AuthenticationRequired" || body.error === "AuthFactorTokenRequired") {
    detail = "Bluesky no aceptó el usuario o la contraseña de aplicación. Revísalos en Ajustes > Conexiones";
  } else if (res.status === 429) {
    detail = "Bluesky pide esperar: se hicieron demasiados pedidos";
  }
  return new NetworkApiError("Bluesky", res.status, detail, body.error);
}

/**
 * Publica en Bluesky por el protocolo AT: abre una sesión con la contraseña de
 * aplicación, sube la imagen si hay y crea la publicación. La sesión no se guarda.
 */
export function createBlueskyPublisher(config: BlueskyConfig) {
  const fetchFn = config.fetchFn ?? fetch;
  const base = `${(config.baseUrl ?? BLUESKY_URL).replace(/\/+$/, "")}/xrpc`;

  async function openSession(): Promise<{ accessJwt: string; did: string; handle?: string }> {
    const res = await fetchFn(`${base}/com.atproto.server.createSession`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: config.handle, password: config.appPassword }),
    });
    if (!res.ok) throw await rejection(res);
    const { accessJwt, did, handle } = (await res.json()) as Session;
    if (!accessJwt || !did) throw new Error("Bluesky no devolvió una sesión");
    return { accessJwt, did, ...(handle ? { handle } : {}) };
  }

  async function uploadImage(token: string, image: { bytes: Uint8Array; contentType: string }) {
    // Bluesky sirve el archivo original a cualquiera: sin esto se vería dónde se sacó la foto.
    const clean = stripImageMetadata(image.bytes, image.contentType);
    if (clean.bytes.length > BLUESKY_MAX_IMAGE_BYTES) throw new Error("Bluesky admite imágenes de hasta 2 MB: usa una más liviana");
    const res = await fetchFn(`${base}/com.atproto.repo.uploadBlob`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": image.contentType },
      body: clean.bytes,
    });
    if (!res.ok) throw await rejection(res);
    const { blob } = (await res.json()) as { blob?: unknown };
    if (!blob) throw new Error("Bluesky no devolvió la imagen subida");
    return {
      $type: "app.bsky.embed.images",
      images: [{ image: blob, alt: "", ...(clean.width && clean.height ? { aspectRatio: { width: clean.width, height: clean.height } } : {}) }],
    };
  }

  return {
    async publish(input: BlueskyPostInput): Promise<{ externalId: string; url?: string }> {
      const session = await openSession();
      const embed = input.image ? await uploadImage(session.accessJwt, input.image) : undefined;
      const facets = blueskyFacets(input.text);
      const res = await sendFinal("Bluesky", () =>
        fetchFn(`${base}/com.atproto.repo.createRecord`, {
          method: "POST",
          headers: { Authorization: `Bearer ${session.accessJwt}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            repo: session.did,
            collection: "app.bsky.feed.post",
            record: {
              $type: "app.bsky.feed.post",
              text: input.text,
              createdAt: new Date().toISOString(),
              ...(facets.length ? { facets } : {}),
              ...(embed ? { embed } : {}),
            },
          }),
        }),
      );
      if (!res.ok) throw await rejection(res);
      // Bluesky dijo que sí: sin la dirección no se puede enlazar, pero salió y no hay que repetirlo.
      const { uri } = await readFinal<{ uri?: string }>("Bluesky", res);
      const key = /\/app\.bsky\.feed\.post\/([\w.~:-]+)$/.exec(uri ?? "")?.[1];
      return { externalId: uri ?? "sin-id", ...(key ? { url: `https://bsky.app/profile/${session.handle ?? session.did}/post/${key}` } : {}) };
    },
  };
}
