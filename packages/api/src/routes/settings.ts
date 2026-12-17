import { HttpError, readJson, send, type Route } from "../http.js";
import type { ApiContext } from "./context.js";

/** Ajustes: proveedor del asistente, credenciales por red e inicio de OAuth de LinkedIn. */
export function settingsRoutes(ctx: ApiContext): Route {
  const { settings } = ctx;
  return async ({ req, res, method, parts }) => {
    if (parts[1] !== "settings" && parts[1] !== "oauth") return false;
    if (!settings) throw new HttpError(404, "Not found");
    const subPath = parts.slice(1).join("/");

    if (method === "GET" && subPath === "settings") {
      send(res, 200, await settings.view());
      return true;
    }
    if (method === "PUT" && subPath === "settings/llm") {
      send(res, 200, await settings.updateLlm(await readJson(req)));
      return true;
    }
    if (method === "POST" && subPath === "settings/llm/test") {
      await readJson(req);
      send(res, 200, await settings.testLlm());
      return true;
    }
    if (method === "PUT" && parts[2] === "networks" && parts[3] && parts.length === 4) {
      send(res, 200, await settings.updateNetwork(parts[3], await readJson(req)));
      return true;
    }
    if (method === "POST" && parts[2] === "networks" && parts[3] && parts[4] === "test") {
      await readJson(req);
      send(res, 200, await settings.testNetwork(parts[3]));
      return true;
    }
    if (method === "POST" && subPath === "oauth/linkedin/start") {
      await readJson(req);
      send(res, 200, await settings.startLinkedinOAuth());
      return true;
    }
    throw new HttpError(404, "Not found");
  };
}
