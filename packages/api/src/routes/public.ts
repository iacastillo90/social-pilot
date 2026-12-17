import { checkReadiness, probeStorage } from "@social-pilot/core";

import { HttpError, send, type Route } from "../http.js";
import { verifyPublicMediaSignature } from "../public-media.js";
import type { ApiContext } from "./context.js";

/** Rutas sin token: salud, preparación, vuelta de OAuth y la imagen firmada para Instagram. */
export function publicRoutes(ctx: ApiContext): Route {
  const { deps, logger, settings } = ctx;
  return async ({ res, url, method, parts }) => {
    if (url.pathname === "/api/health") {
      send(res, 200, { ok: true });
      return true;
    }

    // Listo para recibir tráfico: el almacenamiento lee y escribe. Sin token, como /health.
    if (url.pathname === "/api/ready") {
      const storageDir = deps.storageDir;
      const result = await checkReadiness(
        [
          { name: "actions", check: async () => void (await deps.approvalsStore.list()) },
          ...(storageDir ? [{ name: "storage", check: () => probeStorage(storageDir) }] : []),
        ],
        logger,
      );
      send(res, result.ok ? 200 : 503, result);
      return true;
    }

    // Vuelta desde LinkedIn: es una navegación del navegador, sin cabecera de
    // autorización. La protege el parámetro state de un solo uso.
    if (method === "GET" && url.pathname === "/api/oauth/linkedin/callback") {
      if (!settings) throw new HttpError(404, "Not found");
      const location = await settings.finishLinkedinOAuth(url);
      res.writeHead(302, { Location: location, "Cache-Control": "no-store" });
      res.end();
      return true;
    }

    // Imagen de una publicación para Instagram: la descarga Meta, sin cabecera de
    // autorización. La protege una firma HMAC de corta duración (ver public-media.ts).
    if (method === "GET" && parts[1] === "public-media" && parts[2] && parts.length === 3) {
      const id = parts[2];
      if (!deps.publicMediaSecret || !deps.mediaStore) throw new HttpError(404, "Not found");
      if (!verifyPublicMediaSignature(deps.publicMediaSecret, id, url.searchParams.get("exp"), url.searchParams.get("sig"))) {
        throw new HttpError(403, "Invalid or expired link");
      }
      const { asset, body } = await deps.mediaStore.read(id);
      if (asset.kind !== "post_image") throw new HttpError(404, "Not found");
      res.writeHead(200, {
        "Content-Type": asset.contentType,
        "Content-Length": body.length,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(body);
      return true;
    }

    return false;
  };
}
