import { z } from "zod";

import type { RoutineView } from "@social-pilot/assistant";
import { INBOX_ROUTINE_TEMPLATE, ROUTINE_TEMPLATE, ROUTINE_YAML_MAX_BYTES, routineToYaml } from "@social-pilot/core";

import { readJson, send, type Route } from "../http.js";
import type { ApiContext } from "./context.js";

const yamlSchema = z.object({ yaml: z.string().min(1).max(ROUTINE_YAML_MAX_BYTES) }).strict();
const patchSchema = z.object({ enabled: z.boolean() }).strict();

/**
 * Organizador > Rutinas: rutinas en YAML, su historial (también las tareas en
 * segundo plano) y la proactividad (horas de silencio y revisión periódica).
 * `/api/routines` y `/api/proactivity`.
 */
export function routineRoutes(ctx: ApiContext): Route {
  return async ({ req, res, url, method, parts }) => {
    if (parts[1] === "proactivity" && parts.length === 2) {
      const { proactivity } = ctx.requireRoutines();
      if (method === "GET") {
        send(res, 200, await proactivity.get());
        return true;
      }
      if (method === "PUT") {
        send(res, 200, await proactivity.set(await readJson(req)));
        return true;
      }
      return false;
    }

    if (parts[1] !== "routines") return false;
    const { engine, store, runs } = ctx.requireRoutines();
    const id = parts[2];
    const verb = parts[3];

    if (method === "GET" && !id) {
      const { routines, errors } = await engine.view();
      send(res, 200, { routines: routines.map(withYaml), errors, template: ROUTINE_TEMPLATE, templates: { morning: ROUTINE_TEMPLATE, inbox: INBOX_ROUTINE_TEMPLATE } });
      return true;
    }
    if (method === "GET" && id === "runs" && !verb) {
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 30) || 30, 1), 100);
      const routineId = url.searchParams.get("routineId") ?? undefined;
      send(res, 200, { runs: await runs.list({ limit, routineId }) });
      return true;
    }
    if (method === "POST" && !id) {
      const { yaml } = yamlSchema.parse(await readJson(req));
      const routine = await store.create(yaml);
      send(res, 201, await present(routine.id));
      return true;
    }
    if (!id || id === "runs") return false;

    if (method === "GET" && !verb) {
      send(res, 200, await present(id));
      return true;
    }
    if (method === "PUT" && !verb) {
      const { yaml } = yamlSchema.parse(await readJson(req));
      await store.replace(id, yaml);
      send(res, 200, await present(id));
      return true;
    }
    if (method === "PATCH" && !verb) {
      const { enabled } = patchSchema.parse(await readJson(req));
      await store.setEnabled(id, enabled);
      send(res, 200, await present(id));
      return true;
    }
    if (method === "DELETE" && !verb) {
      await store.remove(id);
      send(res, 200, { ok: true });
      return true;
    }
    if (method === "POST" && verb === "run" && parts.length === 4) {
      // Exige JSON: un formulario de otra página no puede dispararla (CSRF sin preflight).
      await readJson(req);
      send(res, 202, { run: await engine.runNow(id) });
      return true;
    }
    return false;

    async function present(routineId: string) {
      await store.require(routineId);
      const { routines } = await engine.view();
      const routine = routines.find((r) => r.id === routineId);
      return routine ? withYaml(routine) : undefined;
    }
  };
}

/** El YAML de la rutina, para editarla tal como está guardada. */
function withYaml(routine: RoutineView): RoutineView & { yaml: string } {
  return { ...routine, yaml: routineToYaml(routine) };
}
