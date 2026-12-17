import { z } from "zod";

import { SKILL_MAX_BYTES, SKILL_TEMPLATE } from "@social-pilot/core";

import { readJson, send, type Route } from "../http.js";
import type { ApiContext } from "./context.js";

const markdownSchema = z.object({ markdown: z.string().min(1).max(SKILL_MAX_BYTES) }).strict();
const patchSchema = z.object({ enabled: z.boolean() }).strict();

/**
 * Ajustes > Habilidades: las guías en Markdown que el asistente lee cuando un
 * pedido encaja. Las incluidas se apagan o se reemplazan; las propias se crean,
 * se editan y se borran. Solo el panel las escribe. `/api/skills`.
 */
export function skillRoutes(ctx: ApiContext): Route {
  return async ({ req, res, method, parts }) => {
    if (parts[1] !== "skills") return false;
    const skills = ctx.requireSkills();
    const name = parts[2] ? decodeURIComponent(parts[2]) : undefined;
    if (parts.length > 3) return false;

    if (method === "GET" && !name) {
      send(res, 200, { ...(await skills.list()), template: SKILL_TEMPLATE });
      return true;
    }
    if (method === "POST" && !name) {
      const { markdown } = markdownSchema.parse(await readJson(req));
      const skill = await skills.create(markdown);
      ctx.logger.info("skill created", { name: skill.name });
      send(res, 201, skill);
      return true;
    }
    if (!name) return false;
    if (method === "PUT") {
      const { markdown } = markdownSchema.parse(await readJson(req));
      send(res, 200, await skills.replace(name, markdown));
      return true;
    }
    if (method === "PATCH") {
      const { enabled } = patchSchema.parse(await readJson(req));
      send(res, 200, await skills.setEnabled(name, enabled));
      return true;
    }
    if (method === "DELETE") {
      await skills.remove(name);
      ctx.logger.info("skill removed", { name });
      send(res, 200, { ok: true });
      return true;
    }
    return false;
  };
}
