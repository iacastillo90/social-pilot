import { z } from "zod";

import { loadConfig } from "@social-pilot/core";

import { send, type Route } from "../http.js";
import { presentAction } from "../present.js";
import type { ApiContext } from "./context.js";

/** Eventos del registro que devuelve GET /api/audit (los más nuevos). */
const auditLimitSchema = z.coerce.number().int().min(1).max(5000).default(500);

/** Configuración visible, resumen de la portada, cupos y registro de auditoría. */
export function systemRoutes(ctx: ApiContext): Route {
  const { deps } = ctx;
  return async ({ res, url, method, path }) => {
    if (method === "GET" && path === "config") {
      const config = loadConfig();
      send(res, 200, {
        timezone: config.timezone,
        actionTtlMinutes: config.actionTtlMinutes,
        publishingEnabled: await ctx.publishingEnabled(),
        assistantConfigured: await ctx.assistantConfigured(),
        authRequired: Boolean(deps.authToken),
        mediaMode: deps.mediaStore?.mode ?? "none",
        networks: await ctx.connectedNetworks(),
      });
      return true;
    }

    if (method === "GET" && path === "overview") {
      const now = new Date();
      const [actions, quota, audit, drafts] = await Promise.all([
        deps.approvalsStore.list(),
        deps.quotaStore.status(),
        deps.auditLog.readRecent(8),
        deps.draftLog.list(),
      ]);
      const counts: Record<string, number> = {};
      for (const a of actions) {
        const s = presentAction(a, now).status;
        counts[s] = (counts[s] ?? 0) + 1;
      }
      send(res, 200, {
        counts,
        quota,
        publishingEnabled: await ctx.publishingEnabled(),
        conversations: drafts.filter((d) => d.kind === "message_reply").length,
        profileChanges: drafts.filter((d) => d.kind === "profile_update").length,
        openDrafts: drafts.filter((d) => !d.doneAt).length,
        recentAudit: [...audit].reverse(),
      });
      return true;
    }

    if (method === "GET" && path === "quota") {
      send(res, 200, await deps.quotaStore.status());
      return true;
    }

    if (method === "GET" && path === "audit") {
      const limit = auditLimitSchema.parse(url.searchParams.get("limit") ?? undefined);
      const events = await deps.auditLog.readRecent(limit);
      send(res, 200, { events: [...events].reverse() });
      return true;
    }

    return false;
  };
}
