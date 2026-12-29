import type { CredentialsStore } from "@social-pilot/core";

import { anthropicBody, anthropicStreamEvents, parseAnthropicResponse } from "./anthropic.js";
import { llmHeaders, providerErrorMessage, resolveLlmConfig, type ResolvedLlmConfig } from "./config.js";
import { openAiBody, openAiStreamEvents, parseOpenAiResponse } from "./openai.js";
import { readSse } from "./sse.js";
import {
  LlmError,
  type ChatRequest,
  type ChatResult,
  type ChatStreamEvent,
  type LlmClient,
  type LlmRequest,
  type LlmResponse,
} from "./types.js";

/** Códigos con que un proveedor rechaza el contenido del pedido (no la clave ni el cupo). */
const IMAGE_REJECTED = new Set([400, 404, 413, 415, 422]);
const NO_VISION_HINT = "Puede que el modelo elegido no acepte fotos: prueba con uno que las acepte en Ajustes > Asistente.";

export type LlmClientDeps = {
  credentials: CredentialsStore;
  fetchFn?: typeof fetch;
  /** Tiempo máximo de una llamada completa (default 120 s). */
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  /** Cuánto tardó cada llamada y quién respondió (para el registro; nunca el texto). */
  onTiming?: (timing: LlmTiming) => void;
};

export type LlmTiming = {
  provider: string;
  /** Modelo que se pidió. */
  model: string;
  /** Modelo que respondió, según el proveedor. */
  answeredBy: string;
  /** Proveedor real detrás de FreeLLMAPI (`X-Routed-Via`). */
  routedVia?: string;
  /** Intentos fallidos antes de este (`X-Fallback-Attempts`). */
  fallbackAttempts?: string;
  /** Hasta el primer texto o la primera herramienta. */
  firstMs: number;
  totalMs: number;
  tools: number;
  /** Tamaño del pedido: con muchas herramientas, los modelos gratuitos tardan más. */
  requestChars: number;
};

/** Ruta de FreeLLMAPI que ordena los modelos por velocidad, en vez de seguir la cadena de `auto`. */
const FAST_MODEL = "auto:fast";

export type LlmConnectionResult = { ok: true; models: string[]; modelFound: boolean | null };

/**
 * Único cliente LLM del proyecto: lo usan el perfil, los borradores, el chat y
 * la voz. Lee la configuración de Ajustes > Asistente en cada llamada, así un
 * cambio de proveedor o de modelo aplica sin reiniciar. La clave nunca aparece
 * en los mensajes de error.
 */
export function createLlmClient(deps: LlmClientDeps): LlmClient {
  const fetchImpl = deps.fetchFn ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? 120_000;

  async function resolve(): Promise<ResolvedLlmConfig> {
    return resolveLlmConfig((await deps.credentials.read()).llm, deps.env ?? process.env);
  }

  /** Instalaciones de FreeLLMAPI que rechazaron `auto:fast`: siguen con `auto`. */
  const withoutFast = new Set<string>();

  /**
   * En `stream` hay una persona esperando (chat o voz). Con FreeLLMAPI en `auto`, un pedido
   * con herramientas prioriza modelos más capaces y lentos: se pide la ruta rápida. Quien
   * eligió otro modelo en Ajustes conserva el suyo.
   */
  async function postLive(config: ResolvedLlmConfig, request: ChatRequest): Promise<Sent> {
    if (config.provider.id !== "freellmapi" || config.model.toLowerCase() !== "auto" || withoutFast.has(config.baseUrl)) {
      return post(config, request, true);
    }
    try {
      return await post({ ...config, model: FAST_MODEL }, request, true);
    } catch (error) {
      if (!(error instanceof LlmRejectedError) || (error.providerStatus !== 400 && error.providerStatus !== 404)) throw error;
      const sent = await post(config, request, true);
      withoutFast.add(config.baseUrl);
      return sent;
    }
  }

  async function post(config: ResolvedLlmConfig, request: ChatRequest, stream: boolean): Promise<Sent> {
    const anthropic = config.protocol === "anthropic";
    const url = `${config.baseUrl}${anthropic ? "/messages" : "/chat/completions"}`;
    const body = anthropic ? anthropicBody(config.model, request, stream) : openAiBody(config.model, request, stream);
    const payload = JSON.stringify(body);
    const headers = llmHeaders(config, stream ? "text/event-stream" : "application/json");
    if (stream && config.provider.id === "freellmapi") headers["X-FreeLLM-Task-Type"] = "chat";
    const startedAt = performance.now();
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;

    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers,
        body: payload,
        signal,
      });
    } catch (error) {
      if (request.signal?.aborted) throw request.signal.reason;
      const reason = error instanceof Error ? error.message : String(error);
      throw new LlmError(502, `No se pudo conectar con el asistente (${config.baseUrl}): ${reason}`);
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const detail = providerErrorMessage(data);
      // Un modelo que solo entiende texto rechaza la foto con un 4xx y un mensaje poco claro.
      const hasImage = request.messages.some((message) => message.role === "user" && message.images?.length);
      const hint = hasImage && IMAGE_REJECTED.has(res.status) ? ` ${NO_VISION_HINT}` : "";
      throw new LlmRejectedError(res.status, `El asistente respondió ${res.status}${detail ? `: ${detail}` : ""}.${hint}`);
    }
    const report = (firstAt: number, answeredBy: string): void => {
      const routedVia = res.headers.get("x-routed-via");
      const fallbackAttempts = res.headers.get("x-fallback-attempts");
      deps.onTiming?.({
        provider: config.provider.id,
        model: config.model,
        answeredBy,
        ...(routedVia ? { routedVia } : {}),
        ...(fallbackAttempts ? { fallbackAttempts } : {}),
        firstMs: Math.round(firstAt - startedAt),
        totalMs: Math.round(performance.now() - startedAt),
        tools: request.tools?.length ?? 0,
        requestChars: payload.length,
      });
    };
    return { res, report };
  }

  async function chat(request: ChatRequest): Promise<ChatResult> {
    const config = await resolve();
    const { res, report } = await post(config, request, false);
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const result =
      config.protocol === "anthropic" ? parseAnthropicResponse(data, config.model) : parseOpenAiResponse(data, config.model);
    report(performance.now(), result.model);
    return result;
  }

  async function* stream(request: ChatRequest): AsyncGenerator<ChatStreamEvent> {
    const config = await resolve();
    const { res, report } = await postLive(config, request);
    const type = res.headers.get("content-type") ?? "";
    // Un proveedor que ignora `stream: true` responde JSON: se emite entero.
    if (!type.includes("text/event-stream") || !res.body) {
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const result =
        config.protocol === "anthropic" ? parseAnthropicResponse(data, config.model) : parseOpenAiResponse(data, config.model);
      report(performance.now(), result.model);
      if (result.content) yield { type: "text", delta: result.content };
      for (const call of result.toolCalls) yield { type: "tool_call", call };
      yield { type: "done", result };
      return;
    }
    const events = readSse(res.body, request.signal);
    let firstAt: number | undefined;
    try {
      const parsed = config.protocol === "anthropic" ? anthropicStreamEvents(events, config.model) : openAiStreamEvents(events, config.model);
      for await (const event of parsed) {
        firstAt ??= performance.now();
        // Antes de entregarlo: quien lo recibe deja de leer en `done`.
        if (event.type === "done") report(firstAt, event.result.model);
        yield event;
      }
    } catch (error) {
      if (request.signal?.aborted) throw request.signal.reason;
      if (error instanceof LlmError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new LlmError(502, `El asistente cortó la respuesta: ${reason}`);
    }
  }

  return {
    async complete(request: LlmRequest): Promise<LlmResponse> {
      const result = await chat({
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.prompt },
        ],
        maxTokens: request.maxTokens ?? 2_000,
        temperature: request.temperature ?? 0.4,
        signal: request.signal,
      });
      if (!result.content) throw new LlmError(502, "El asistente respondió sin texto.");
      return { text: result.content, model: result.model };
    },
    chat,
    stream,
  };
}

type Sent = { res: Response; report: (firstAt: number, answeredBy: string) => void };

/** El proveedor contestó con un error; `providerStatus` es su código (el de la API sigue siendo 502). */
class LlmRejectedError extends LlmError {
  constructor(
    readonly providerStatus: number,
    message: string,
  ) {
    super(502, message);
  }
}

/**
 * Comprueba que el proveedor configurado responda. Es el "Probar conexión" de
 * Ajustes: usa la misma resolución que el cliente.
 */
export async function testLlmConnection(deps: LlmClientDeps): Promise<LlmConnectionResult> {
  const fetchImpl = deps.fetchFn ?? globalThis.fetch;
  const config = resolveLlmConfig((await deps.credentials.read()).llm, deps.env ?? process.env);
  const headers = llmHeaders(config);
  delete headers["Content-Type"];

  let res: Response;
  try {
    res = await fetchImpl(`${config.baseUrl}/models`, { headers, signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000) });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new LlmError(502, `No se pudo conectar con ${config.baseUrl}: ${reason}`);
  }
  if (!res.ok) throw new LlmError(502, `El proveedor respondió ${res.status}. Revisa la API key y la URL base.`);
  const data = (await res.json().catch(() => ({}))) as { data?: { id?: string }[] };
  const models = (data.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === "string");
  return { ok: true, models: models.slice(0, 50), modelFound: config.model ? models.includes(config.model) : null };
}

/**
 * Extrae el primer objeto JSON de una respuesta de LLM: tolera bloques
 * ```json, texto antes o después y comas finales.
 */
export function parseJsonFromText(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) throw new LlmError(502, "El asistente no devolvió JSON.");
  const slice = candidate.slice(start, end + 1);
  try {
    return JSON.parse(slice);
  } catch {
    try {
      return JSON.parse(slice.replace(/,\s*([}\]])/g, "$1"));
    } catch {
      throw new LlmError(502, "El asistente devolvió JSON inválido. Prueba de nuevo o con otro modelo.");
    }
  }
}
