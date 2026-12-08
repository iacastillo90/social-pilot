import { z } from "zod";

import { ACTION_TYPES, PENDING_ACTION_STATUSES, QUOTA_ACTIONS } from "../types.js";

const actionIdSchema = z.string().min(1);
const visibilitySchema = z.enum(["PUBLIC", "CONNECTIONS"]);
const pendingStatusSchema = z.enum(PENDING_ACTION_STATUSES);
const quotaActionSchema = z.enum(QUOTA_ACTIONS);

export const linkedinGetQuotaStatusInputSchema = z.object({}).strict();

export const linkedinGetQuotaStatusOutputSchema = z
  .object({
    date: z.string(),
    timezone: z.string(),
    limits: z.record(quotaActionSchema, z.number().int().nonnegative()),
    used: z.record(quotaActionSchema, z.number().int().nonnegative()),
    remaining: z.record(quotaActionSchema, z.number().int().nonnegative()),
  })
  .strict();

export const linkedinDraftPostInputSchema = z
  .object({
    text: z.string().min(1).max(3000),
    visibility: visibilitySchema,
  })
  .strict();

export const linkedinDraftPostOutputSchema = z
  .object({
    actionId: actionIdSchema,
    preview: z.string(),
    payloadHash: z.string(),
    expiresAt: z.string(),
    status: z.literal("pending"),
  })
  .strict();

export const linkedinDraftMessageReplyInputSchema = z
  .object({
    threadId: z.string().min(1),
    message: z.string().min(1).max(3000),
    tone: z.enum(["neutral", "warm", "direct"]).optional(),
    /** Mensaje que recibió el usuario, para mostrarlo como contexto junto a la respuesta. */
    receivedMessage: z.string().max(3000).optional(),
    /** Nombre de la persona que escribió, si se conoce. */
    contactName: z.string().max(100).optional(),
  })
  .strict();

export const linkedinDraftMessageReplyOutputSchema = z
  .object({
    draft: z.string(),
    note: z.string(),
  })
  .strict();

export const linkedinDraftProfileUpdateInputSchema = z
  .object({
    section: z.enum(["headline", "about", "experience"]),
    proposedText: z.string().min(1).max(3000),
    rationale: z.string().max(1000).optional(),
    /** Texto actual de esa sección, si el usuario lo compartió, para mostrar la comparación. */
    currentText: z.string().max(3000).optional(),
  })
  .strict();

export const linkedinDraftProfileUpdateOutputSchema = z
  .object({
    draft: z.string(),
    note: z.string(),
  })
  .strict();

export const linkedinListPendingActionsInputSchema = z
  .object({
    status: pendingStatusSchema.optional(),
  })
  .strict();

export const linkedinListPendingActionsOutputSchema = z
  .object({
    actions: z.array(
      z
        .object({
          actionId: actionIdSchema,
          type: z.enum(ACTION_TYPES),
          status: pendingStatusSchema,
          createdAt: z.string(),
          expiresAt: z.string(),
        })
        .strict(),
    ),
  })
  .strict();

export const linkedinExecuteApprovedInputSchema = z
  .object({
    actionId: actionIdSchema,
  })
  .strict();

export const linkedinExecuteApprovedOutputSchema = z
  .object({
    actionId: actionIdSchema,
    status: z.literal("executed"),
    result: z.unknown(),
  })
  .strict();

export const TOOL_NAMES = [
  "linkedin_get_quota_status",
  "linkedin_draft_post",
  "linkedin_draft_message_reply",
  "linkedin_draft_profile_update",
  "linkedin_list_pending_actions",
  "linkedin_execute_approved",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export const linkedinGetPersonaInputSchema = z.object({}).strict();

export const linkedinGetPersonaOutputSchema = z
  .object({
    brief: z.string(),
    insights: z.array(z.object({ kind: z.string(), text: z.string(), sources: z.array(z.string()) }).strict()),
    plan: z
      .object({
        topics: z.array(z.string()),
        postsPerWeek: z.number(),
        tone: z.string(),
        audience: z.string(),
        language: z.string(),
      })
      .strict(),
  })
  .strict();
