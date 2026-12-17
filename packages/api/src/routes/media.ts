import { HttpError, readMultipart, send, type Route } from "../http.js";
import { MEDIA_KINDS, type MediaKind } from "../media.js";
import type { ApiContext } from "./context.js";

/** Subir, listar, leer y borrar archivos: `/api/media[/<id>]`. */
export function mediaRoutes(ctx: ApiContext): Route {
  const { deps } = ctx;
  return async ({ req, res, url, method, parts, path }) => {
    if (parts[1] !== "media") return false;
    const store = deps.mediaStore;

    if (method === "POST" && path === "media") {
      if (!store) throw new HttpError(501, "Media store not configured");
      const input = await readMultipart(req);
      send(res, 201, await store.save(input));
      return true;
    }

    if (method === "GET" && path === "media") {
      if (!store) throw new HttpError(501, "Media store not configured");
      const rawKind = url.searchParams.get("kind");
      const kind = rawKind && MEDIA_KINDS.includes(rawKind as MediaKind) ? (rawKind as MediaKind) : undefined;
      const assets = await store.list(kind);
      send(res, 200, { assets, mode: store.mode });
      return true;
    }

    const id = parts[2];
    if (method === "GET" && id && parts.length === 3) {
      if (!store) throw new HttpError(501, "Media store not configured");
      const { asset, body } = await store.read(id);
      const safeFilename = asset.filename.replace(/["\r\n]/g, "");
      res.writeHead(200, {
        "Content-Type": asset.contentType,
        "Content-Length": body.length,
        "Content-Disposition": `inline; filename="${safeFilename}"`,
        "Cache-Control": "private, max-age=300",
        // Un archivo subido nunca se interpreta como página ni como script del panel.
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
      });
      res.end(body);
      return true;
    }

    if (method === "DELETE" && id && parts.length === 3) {
      if (!store) throw new HttpError(501, "Media store not configured");
      const removed = await store.remove(id);
      if (!removed) throw new HttpError(404, "Media not found");
      send(res, 200, { ok: true });
      return true;
    }

    return false;
  };
}
