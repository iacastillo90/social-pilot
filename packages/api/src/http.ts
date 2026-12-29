import http from "node:http";

import { z } from "zod";

import {
  ConflictError,
  ConnectorInputError,
  DeviceInputError,
  NotFoundError,
  PlannerInputError,
  PlannerNotFoundError,
  PostRuleError,
  PublishError,
  QuotaExceededError,
  RoutineInputError,
  RoutineNotFoundError,
  SkillInputError,
  SkillNotFoundError,
  ValidationError,
  WebError,
} from "@social-pilot/core";
import { ConversationNotFoundError, RoutineBusyError, RoutineNotReadyError } from "@social-pilot/assistant";

import { CvExtractionError } from "./cv.js";
import { LlmError } from "./llm.js";
import { MAX_VIDEO_BYTES, MEDIA_KINDS, MediaError, type MediaKind } from "./media.js";
import { PersonaError } from "./persona.js";
import { ResearchError } from "./research.js";
import { SettingsError } from "./settings.js";
import { PairingLimitError, PairingNotFoundError } from "./telegram-access.js";

/** Error con su código HTTP; el mensaje llega tal cual a quien llamó. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Una petición ya separada en partes: `/api/a/b` da `parts = ["api","a","b"]` y `path = "a/b"`. */
export type RouteRequest = {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  method: string;
  parts: string[];
  path: string;
};

/** Atiende la petición y devuelve true, o devuelve false para que la pruebe la siguiente área. */
export type Route = (request: RouteRequest) => Promise<boolean>;

const MAX_BODY_BYTES = 64 * 1024;

/**
 * Cabecera propia que exige toda subida multipart. Un formulario HTML de otra
 * web puede mandar multipart sin preflight CORS, pero no una cabecera propia:
 * así una página ajena no puede subir archivos aunque la API no tenga token.
 */
export const CLIENT_HEADER = "x-social-pilot-client";

export async function readJson(req: http.IncomingMessage, maxBytes: number = MAX_BODY_BYTES): Promise<unknown> {
  const type = req.headers["content-type"] ?? "";
  if (!type.startsWith("application/json")) {
    throw new HttpError(415, "Content-Type must be application/json");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) {
      throw new HttpError(413, "Request body too large");
    }
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf-8");
  if (raw.trim() === "") {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
}

export async function readMultipart(
  req: http.IncomingMessage,
  maxBytes: number = MAX_VIDEO_BYTES + 64 * 1024,
): Promise<{ kind: MediaKind; filename: string; contentType: string; body: Buffer }> {
  if (!req.headers[CLIENT_HEADER]) {
    throw new HttpError(403, `Missing ${CLIENT_HEADER} header`);
  }
  const type = req.headers["content-type"] ?? "";
  if (!type.startsWith("multipart/form-data")) {
    throw new HttpError(415, "Content-Type must be multipart/form-data");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) {
      throw new HttpError(413, "Request body too large");
    }
    chunks.push(chunk as Buffer);
  }
  const bodyBuffer = Buffer.concat(chunks);
  try {
    const res = new Response(bodyBuffer, { headers: { "content-type": type } });
    const form = await res.formData();
    const kindRaw = form.get("kind");
    const file = form.get("file");

    if (typeof kindRaw !== "string" || kindRaw.trim() === "") {
      throw new HttpError(400, "Missing or invalid 'kind' field in form data");
    }
    const kind = kindRaw.trim() as MediaKind;
    if (!MEDIA_KINDS.includes(kind)) {
      throw new HttpError(400, `Unsupported media kind: ${kindRaw}`);
    }
    if (!file || typeof file === "string") {
      throw new HttpError(400, "Missing file in form data");
    }

    const fileObj = file as unknown as { name: string; type: string; arrayBuffer: () => Promise<ArrayBuffer> };
    const arrayBuffer = await fileObj.arrayBuffer();
    return {
      kind,
      filename: fileObj.name || "file",
      contentType: fileObj.type || "application/octet-stream",
      body: Buffer.from(arrayBuffer),
    };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, `Failed to parse form data: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Cabeceras de seguridad de toda respuesta de la API (OWASP Secure Headers).
 * La API solo responde JSON, medios y una redirección: nada debe cargarse como
 * página, en un marco ni mandar el Referer (la vuelta de OAuth trae `code`).
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
};

export function setSecurityHeaders(res: http.ServerResponse): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
}

export function send(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(data);
}

/** Código HTTP de un error conocido; undefined si no se esperaba. */
export function statusOf(error: unknown): number | undefined {
  if (error instanceof HttpError || error instanceof SettingsError || error instanceof MediaError) return error.status;
  if (error instanceof LlmError || error instanceof PersonaError) return error.status;
  if (error instanceof z.ZodError) return 400;
  if (
    error instanceof PostRuleError ||
    error instanceof ValidationError ||
    error instanceof ResearchError ||
    error instanceof WebError ||
    error instanceof PlannerInputError ||
    error instanceof ConnectorInputError ||
    error instanceof DeviceInputError ||
    error instanceof RoutineInputError ||
    error instanceof SkillInputError
  ) {
    return 400;
  }
  if (error instanceof NotFoundError || error instanceof ConversationNotFoundError || error instanceof PlannerNotFoundError || error instanceof RoutineNotFoundError || error instanceof SkillNotFoundError || error instanceof PairingNotFoundError) return 404;
  if (error instanceof ConflictError || error instanceof RoutineBusyError || error instanceof RoutineNotReadyError || error instanceof PairingLimitError) return 409;
  if (error instanceof CvExtractionError) return 422;
  if (error instanceof QuotaExceededError) return 429;
  if (error instanceof PublishError) return 502;
  return undefined;
}
