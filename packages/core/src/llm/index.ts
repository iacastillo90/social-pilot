import { LLM_PROVIDERS, type CredentialValues, type CredentialsStore } from "../credentials/index.js";

/**
 * Cliente mínimo para el LLM configurado en Ajustes > Asistente. Habla el
 * protocolo de OpenAI (chat/completions: FreeLLMAPI, OpenAI, Gemini,
 * OpenRouter u otro compatible) o el de Anthropic (messages). La clave nunca
 * sale en mensajes de error.
 */

export class LlmError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "LlmError";
  }
}

export type LlmRequest = {
  system: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
};

export type LlmResponse = { text: string; model: string };

export type LlmClient = { complete(request: LlmRequest): Promise<LlmResponse> };

export type LlmClientDeps = {
  credentials: CredentialsStore;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
};

export type LlmConnectionResult = { ok: true; models: string[]; modelFound: boolean | null };

type ResolvedLlm = {
  provider: (typeof LLM_PROVIDERS)[number];
  baseUrl: string;
  model: string;
  apiKey?: string;
};

/**
 * Resuelve proveedor, URL base, modelo y clave desde lo guardado en Ajustes.
 * `LLM_BASE_URL` solo aplica a FreeLLMAPI: en Docker el servicio se llama
 * `freellmapi` y fuera de Docker apunta al host, sin pisar la URL de otros
 * proveedores.
 */
function resolveLlmConfig(llm: CredentialValues): ResolvedLlm {
  const provider = LLM_PROVIDERS.find((p) => p.id === llm.provider);
  if (!provider) throw new LlmError(400, "Configura el asistente (LLM) en Ajustes > Asistente.");
  const envBaseUrl = provider.id === "freellmapi" ? process.env.LLM_BASE_URL : undefined;
  const baseUrl = (llm.baseUrl || envBaseUrl || provider.defaultBaseUrl || "").replace(/\/+$/, "");
  if (!baseUrl) throw new LlmError(400, "Falta la URL base del asistente en Ajustes > Asistente.");
  const model = (llm.model ?? "").trim();
  if (!model) throw new LlmError(400, "Falta el modelo del asistente en Ajustes > Asistente.");
  if (provider.keyRequired && !llm.apiKey) {
    throw new LlmError(400, "Este proveedor necesita una API key (Ajustes > Asistente).");
  }
  return { provider, baseUrl, model, ...(llm.apiKey ? { apiKey: llm.apiKey } : {}) };
}

function authHeaders(provider: ResolvedLlm["provider"], apiKey: string | undefined): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
  if (!apiKey) return headers;
  if (provider.auth === "anthropic") {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

export function createLlmClient(deps: LlmClientDeps): LlmClient {
  const fetchImpl = deps.fetchFn ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? 120_000;

  return {
    async complete(request: LlmRequest): Promise<LlmResponse> {
      const llm = resolveLlmConfig((await deps.credentials.read()).llm);

      const maxTokens = request.maxTokens ?? 2_000;
      const temperature = request.temperature ?? 0.4;
      const anthropic = llm.provider.auth === "anthropic";
      const headers = authHeaders(llm.provider, llm.apiKey);
      let url: string;
      let body: unknown;
      if (anthropic) {
        url = `${llm.baseUrl}/messages`;
        body = {
          model: llm.model,
          max_tokens: maxTokens,
          temperature,
          system: request.system,
          messages: [{ role: "user", content: request.prompt }],
        };
      } else {
        url = `${llm.baseUrl}/chat/completions`;
        body = {
          model: llm.model,
          max_tokens: maxTokens,
          temperature,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.prompt },
          ],
        };
      }

      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new LlmError(502, `No se pudo conectar con el asistente (${llm.baseUrl}): ${reason}`);
      }
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        const detail = extractErrorMessage(data);
        throw new LlmError(502, `El asistente respondió ${res.status}${detail ? `: ${detail}` : ""}.`);
      }

      const text = anthropic ? anthropicText(data) : openAiText(data);
      if (!text) throw new LlmError(502, "El asistente respondió sin texto.");
      return { text, model: typeof data.model === "string" ? data.model : llm.model };
    },
  };
}

/**
 * Comprueba que el proveedor configurado responda. Es el "Probar conexión" de
 * Ajustes: usa la misma resolución que el cliente, así lo que pasa acá es lo
 * que va a usar la voz o el dashboard.
 */
export async function testLlmConnection(deps: LlmClientDeps): Promise<LlmConnectionResult> {
  const fetchImpl = deps.fetchFn ?? globalThis.fetch;
  const llm = resolveLlmConfig((await deps.credentials.read()).llm);
  const headers = authHeaders(llm.provider, llm.apiKey);
  delete headers["Content-Type"];

  let res: Response;
  try {
    res = await fetchImpl(`${llm.baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new LlmError(502, `No se pudo conectar con ${llm.baseUrl}: ${reason}`);
  }
  if (!res.ok) {
    throw new LlmError(502, `El proveedor respondió ${res.status}. Revisa la API key y la URL base.`);
  }
  const data = (await res.json().catch(() => ({}))) as { data?: { id?: string }[] };
  const models = (data.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === "string");
  return { ok: true, models: models.slice(0, 50), modelFound: llm.model ? models.includes(llm.model) : null };
}

function extractErrorMessage(data: Record<string, unknown>): string {
  const error = data.error;
  if (typeof error === "string") return error.slice(0, 200);
  if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string") {
    return (error as { message: string }).message.slice(0, 200);
  }
  return "";
}

function openAiText(data: Record<string, unknown>): string {
  const choices = Array.isArray(data.choices) ? data.choices : [];
  const first = choices[0] as { message?: { content?: unknown } } | undefined;
  const content = first?.message?.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part: unknown) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
      .join("")
      .trim();
  }
  return "";
}

function anthropicText(data: Record<string, unknown>): string {
  const content = Array.isArray(data.content) ? data.content : [];
  return content
    .map((block: unknown) => {
      const b = block as { type?: unknown; text?: unknown };
      return b.type === "text" && typeof b.text === "string" ? b.text : "";
    })
    .join("")
    .trim();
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
