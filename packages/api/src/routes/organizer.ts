import { z } from "zod";

import { HttpError, readJson, send, type Route } from "../http.js";
import { plannerRoute } from "../planner-routes.js";
import type { ApiContext } from "./context.js";

const deviceNameSchema = z.object({ name: z.string().trim().min(1).max(80) }).strict();

/** Organizador personal (tareas, notas, recordatorios, agenda, memoria, política) y dispositivos de voz. */
export function organizerRoutes(ctx: ApiContext): Route {
  const { deps } = ctx;
  return async ({ req, res, url, method, parts }) => {
    if (parts[1] === "planner" || parts[1] === "notifications" || (parts[1] === "assistant" && parts[2] === "policy")) {
      if (!deps.planner) throw new HttpError(501, "El organizador no está configurado en esta API.");
      const result = await plannerRoute(deps.planner, method, parts, url.searchParams, () => readJson(req));
      if (!result) return false;
      send(res, result.status, result.body);
      return true;
    }

    if (parts[1] === "devices" && parts.length <= 3) {
      if (!deps.devices) throw new HttpError(501, "El registro de dispositivos no está configurado en esta API.");
      const id = parts[2];
      if (method === "GET" && !id) {
        send(res, 200, { devices: await deps.devices.list() });
        return true;
      }
      if (method === "POST" && !id) {
        const body = deviceNameSchema.parse(await readJson(req));
        send(res, 201, await deps.devices.create(body.name));
        return true;
      }
      if (method === "PATCH" && id) {
        const body = deviceNameSchema.parse(await readJson(req));
        send(res, 200, await deps.devices.rename(id, body.name));
        return true;
      }
      if (method === "DELETE" && id) {
        await deps.devices.remove(id);
        send(res, 200, { ok: true });
        return true;
      }
    }

    return false;
  };
}
