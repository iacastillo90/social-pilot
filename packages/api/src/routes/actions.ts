import { z } from "zod";

import { linkedinDraftPostInputSchema, networkOf, PENDING_ACTION_STATUSES, POST_NETWORKS, runsOnApproval, type PostNetwork, whatsappDraftMessageInputSchema } from "@social-pilot/core";

import { HttpError, readJson, send, type Route } from "../http.js";
import { presentAction } from "../present.js";
import type { ApiContext } from "./context.js";

const decisionSchema = z
  .object({
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
    reviewer: z.string().min(1).max(100).optional(),
    reason: z.string().min(1).max(200).optional(),
    scheduledFor: z.string().datetime({ offset: true }).optional(),
    /** Aprobar y ejecutar ya; la respuesta trae cómo quedó. No vale para WhatsApp. */
    execute: z.literal(true).optional(),
  })
  .strict();

const postImageId = z.string().min(1).max(200);

/**
 * El dashboard envía el estado completo: red (LinkedIn si falta), texto, imagen
 * o video. El largo por red y qué medio exige cada una lo valida el servicio.
 */
const postSchema = z
  .object({
    network: z.enum(POST_NETWORKS).optional(),
    text: z.string().min(1).max(5000),
    visibility: linkedinDraftPostInputSchema.shape.visibility,
    imageMediaId: postImageId.optional(),
    videoMediaId: postImageId.optional(),
  })
  .strict();

const networkFilterSchema = z.enum([...POST_NETWORKS, "whatsapp"]).optional();

const messageSchema = whatsappDraftMessageInputSchema;

const editSchema = z
  .object({
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
    reviewer: z.string().min(1).max(100).optional(),
    text: z.string().min(1).max(5000),
    visibility: linkedinDraftPostInputSchema.shape.visibility,
    /** Clave ausente: conserva la imagen; null: la quita; string: la reemplaza. */
    imageMediaId: postImageId.nullable().optional(),
  })
  .strict();

const statusSchema = z.enum(PENDING_ACTION_STATUSES).optional();
const draftKindSchema = z.enum(["message_reply", "profile_update", "whatsapp_link"]).optional();

/** Hasta cuándo se puede programar una publicación aprobada. */
const MAX_SCHEDULE_MS = 30 * 864e5;

/** Borradores de respuesta y de perfil: `/api/drafts`. */
export function draftRoutes(ctx: ApiContext): Route {
  const { deps } = ctx;
  return async ({ req, res, url, method, parts, path }) => {
    if (method === "GET" && path === "drafts") {
      const kind = draftKindSchema.parse(url.searchParams.get("kind") ?? undefined);
      const drafts = await deps.draftLog.list(kind);
      send(res, 200, { drafts: [...drafts].reverse() });
      return true;
    }

    if (method === "POST" && parts[1] === "drafts" && parts[2] && (parts[3] === "done" || parts[3] === "undone") && parts.length === 4) {
      await readJson(req);
      send(res, 200, await deps.draftLog.setDone(parts[2], parts[3] === "done"));
      return true;
    }

    return false;
  };
}

/**
 * La cola de aprobación: crear publicaciones y mensajes, listarlos, editarlos,
 * aprobarlos o rechazarlos (decisión humana con el hash del contenido) y ejecutarlos.
 */
export function actionRoutes(ctx: ApiContext): Route {
  const { deps, service } = ctx;
  return async ({ req, res, url, method, parts, path }) => {
    if (method === "POST" && path === "posts") {
      const body = postSchema.parse(await readJson(req));
      await ctx.assertPostImage(body.imageMediaId, body.network);
      await ctx.assertPostVideo(body.videoMediaId);
      const action = await service.draftPost({
        text: body.text,
        visibility: body.visibility,
        ...(body.network && body.network !== "linkedin" ? { network: body.network } : {}),
        ...(body.imageMediaId ? { imageMediaId: body.imageMediaId } : {}),
        ...(body.videoMediaId ? { videoMediaId: body.videoMediaId } : {}),
      });
      send(res, 201, presentAction(action));
      return true;
    }

    if (method === "POST" && path === "messages") {
      const body = messageSchema.parse(await readJson(req));
      send(res, 201, presentAction(await service.draftMessage(body)));
      return true;
    }

    if (parts[1] !== "actions") return false;
    const id = parts[2];
    const verb = parts[3];

    if (method === "GET" && !id) {
      const status = statusSchema.parse(url.searchParams.get("status") ?? undefined);
      const network = networkFilterSchema.parse(url.searchParams.get("network") ?? undefined);
      const now = new Date();
      const actions = (await deps.approvalsStore.list())
        .map((a) => presentAction(a, now))
        .filter((a) => (!status || a.status === status) && (!network || a.network === network))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      send(res, 200, { actions });
      return true;
    }

    if (method === "GET" && id && !verb) {
      const action = await deps.approvalsStore.get(id);
      if (!action) throw new HttpError(404, `Action not found: ${id}`);
      send(res, 200, presentAction(action));
      return true;
    }

    if (method === "POST" && id && (verb === "approve" || verb === "reject")) {
      const body = decisionSchema.parse(await readJson(req));
      const by = `${body.reviewer ?? "sin nombre"} (dashboard)`;
      if (verb === "reject" && body.scheduledFor) throw new HttpError(400, "scheduledFor only applies to approve");
      if (body.execute) {
        if (verb === "reject" || body.scheduledFor) throw new HttpError(400, "execute only applies to approve without scheduledFor");
        const target = await deps.approvalsStore.get(id);
        if (target && !runsOnApproval(target)) throw new HttpError(400, "This type of action is not executed on approval");
      }
      if (body.scheduledFor && new Date(body.scheduledFor).getTime() > Date.now() + MAX_SCHEDULE_MS) {
        throw new HttpError(400, "scheduledFor must be within 30 days");
      }
      const options = {
        by,
        expectedHash: body.payloadHash,
        ...(body.reason ? { reason: body.reason } : {}),
        ...(body.scheduledFor ? { scheduledFor: body.scheduledFor } : {}),
        ...(body.execute ? { execute: { channel: "dashboard" as const } } : {}),
      };
      const action = verb === "approve" ? await service.approve(id, options) : await service.reject(id, options);
      send(res, 200, presentAction(action.executeRequestedAt ? await ctx.executor.settle(id) : action));
      return true;
    }

    if (method === "PUT" && id && !verb) {
      const body = editSchema.parse(await readJson(req));
      const existing = await deps.approvalsStore.get(id);
      const currentImage = (existing?.payload as { imageMediaId?: string } | undefined)?.imageMediaId;
      const imageMediaId = body.imageMediaId === undefined ? currentImage : body.imageMediaId;
      await ctx.assertPostImage(imageMediaId, existing ? (networkOf(existing) as PostNetwork) : undefined);
      const by = `${body.reviewer ?? "sin nombre"} (dashboard)`;
      const action = await service.editPost(
        id,
        { text: body.text, visibility: body.visibility, imageMediaId: imageMediaId ?? null },
        { by, expectedHash: body.payloadHash },
      );
      send(res, 200, presentAction(action));
      return true;
    }

    if (method === "POST" && id && verb === "unschedule") {
      await readJson(req);
      send(res, 200, presentAction(await deps.approvalsStore.unschedule(id)));
      return true;
    }

    if (method === "POST" && id && verb === "execute") {
      await readJson(req);
      send(res, 200, presentAction(await service.execute(id, "dashboard")));
      return true;
    }

    return false;
  };
}
