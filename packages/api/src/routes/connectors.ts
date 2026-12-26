import { z } from "zod";

import { CONNECTOR_DECISIONS } from "@social-pilot/core";

import { HttpError, readJson, send, type Route } from "../http.js";
import type { ApiContext } from "./context.js";

const tokenSchema = z.string().trim().min(1).max(4096);

const createSchema = z
  .object({
    id: z.string().min(1).max(24),
    name: z.string().min(1).max(60),
    url: z.string().min(1).max(2048),
    readOnly: z.boolean().optional(),
    token: tokenSchema.optional(),
  })
  .strict();

const patchSchema = z
  .object({
    name: z.string().min(1).max(60).optional(),
    url: z.string().min(1).max(2048).optional(),
    enabled: z.boolean().optional(),
    readOnly: z.boolean().optional(),
    tools: z.record(z.string().min(1).max(128), z.enum(CONNECTOR_DECISIONS)).optional(),
    /** string: reemplaza el token; null: lo borra; ausente: lo deja como está. */
    token: tokenSchema.nullable().optional(),
  })
  .strict();

/**
 * Ajustes > Conectores: servidores MCP externos, su token (cifrado y nunca
 * devuelto entero) y el permiso de cada herramienta. `/api/connectors`.
 */
export function connectorRoutes(ctx: ApiContext): Route {
  return async ({ req, res, method, parts }) => {
    if (parts[1] !== "connectors") return false;
    const { hub, store, credentials } = ctx.requireConnectors();
    const id = parts[2];
    const verb = parts[3];

    const present = async (options: { fresh?: boolean; only?: string } = {}) => {
      const [statuses, tokens] = await Promise.all([hub.status(options), credentials.maskedConnectorTokens()]);
      return statuses.map((s) => ({ ...s, token: tokens[s.id] ?? { set: false } }));
    };
    const one = async (connectorId: string, fresh: boolean) => {
      const [status] = await present({ fresh, only: connectorId });
      if (!status) throw new HttpError(404, `Connector not found: ${connectorId}`);
      return status;
    };

    if (method === "GET" && !id) {
      send(res, 200, { connectors: await present() });
      return true;
    }

    if (method === "POST" && !id) {
      const body = createSchema.parse(await readJson(req));
      const connector = await store.create({ id: body.id, name: body.name, url: body.url, readOnly: body.readOnly });
      if (body.token) await credentials.setConnectorToken(connector.id, body.token);
      send(res, 201, await one(connector.id, true));
      return true;
    }

    if (!id || parts.length > 4) return false;

    if (method === "PATCH" && !verb) {
      const body = patchSchema.parse(await readJson(req));
      await store.require(id);
      await store.update(id, { name: body.name, url: body.url, enabled: body.enabled, readOnly: body.readOnly, tools: body.tools });
      if (body.token !== undefined) await credentials.setConnectorToken(id, body.token);
      if (body.url !== undefined || body.token !== undefined || body.enabled !== undefined) await hub.forget(id);
      send(res, 200, await one(id, body.url !== undefined || body.token !== undefined || body.enabled === true));
      return true;
    }

    if (method === "DELETE" && !verb) {
      await store.remove(id);
      await credentials.setConnectorToken(id, null);
      await hub.forget(id);
      send(res, 200, { deleted: id });
      return true;
    }

    if (method === "POST" && verb === "test") {
      await readJson(req);
      await store.require(id);
      await hub.forget(id);
      send(res, 200, await one(id, true));
      return true;
    }

    return false;
  };
}
