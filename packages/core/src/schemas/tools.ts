import { z } from "zod";

import { ACTION_TYPES, PENDING_ACTION_STATUSES, POST_NETWORKS, QUOTA_ACTIONS } from "../types.js";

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

/** Tope propio: el texto viaja en la dirección del enlace y una muy larga puede no abrir. */
export const WHATSAPP_LINK_MAX_CHARS = 1500;

const mediaIdSchema = z.string().min(1).max(200);

/**
 * Publicación para cualquier red. Las reglas propias de cada una (largo del
 * texto, imagen obligatoria en Instagram, video obligatorio en TikTok) las
 * aplica el servicio, para que valgan igual desde el MCP, la API y la voz.
 */
export const socialDraftPostInputSchema = z
  .object({
    network: z.enum(POST_NETWORKS),
    text: z.string().min(1).max(5000),
    visibility: visibilitySchema.default("PUBLIC"),
    imageMediaId: mediaIdSchema.optional(),
    videoMediaId: mediaIdSchema.optional(),
  })
  .strict();

export const socialDraftPostOutputSchema = linkedinDraftPostOutputSchema.extend({ network: z.enum(POST_NETWORKS) });

/** Mensaje de WhatsApp a un número en formato internacional; espera aprobación humana. */
export const whatsappTemplateSchema = z
  .object({
    name: z.string().min(1).max(512).describe("Nombre de la plantilla aprobada en WhatsApp Manager"),
    language: z.string().min(2).max(6).describe("Código del idioma aprobado, por ejemplo es o es_AR"),
    params: z.array(z.string().min(1).max(1024)).max(20).default([]).describe("Valores de {{1}}, {{2}}… en orden"),
  })
  .strict();

/** Texto libre (solo dentro de 24 h desde el último mensaje de la persona) o una plantilla aprobada. */
export const whatsappDraftMessageInputSchema = z
  .object({
    to: z.string().min(8).max(20),
    text: z.string().min(1).max(4096).optional(),
    template: whatsappTemplateSchema.optional(),
  })
  .strict();

export const whatsappDraftMessageOutputSchema = z
  .object({
    actionId: actionIdSchema,
    to: z.string(),
    preview: z.string(),
    payloadHash: z.string(),
    expiresAt: z.string(),
    status: z.literal("pending"),
  })
  .strict();

/** Mensaje para el WhatsApp personal: queda listo y lo envía la persona. */
export const whatsappPrepareMessageInputSchema = z
  .object({
    to: z.string().min(8).max(20).optional().describe("Número con código de país. Si no se sabe, se omite: no inventarlo"),
    contactName: z.string().trim().min(1).max(100).optional().describe("A quién va, como lo nombró la persona"),
    text: z.string().trim().min(1).max(WHATSAPP_LINK_MAX_CHARS),
  })
  .strict();

export const whatsappPrepareMessageOutputSchema = z
  .object({
    draftId: z.string().min(1),
    to: z.string().optional(),
    contactName: z.string().optional(),
    preview: z.string(),
    status: z.literal("ready"),
    note: z.string(),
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
          /** Red de destino; "conector" en una llamada a un servidor MCP externo. */
          network: z.string(),
          /** Solo en las llamadas a conectores: herramienta y argumentos. */
          summary: z.string().optional(),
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
  "social_draft_post",
  "whatsapp_draft_message",
  "whatsapp_prepare_message",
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
