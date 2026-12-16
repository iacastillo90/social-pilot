import { LLM_PROVIDERS, type CredentialValues, type LlmProviderDefinition } from "@social-pilot/core";

import { LlmError } from "./types.js";

export type LlmProtocol = "openai" | "anthropic";

export type ResolvedLlmConfig = {
  provider: LlmProviderDefinition;
  protocol: LlmProtocol;
  baseUrl: string;
  model: string;
  apiKey?: string;
};

/**
 * Resuelve proveedor, URL base, modelo y clave desde lo guardado en Ajustes.
 * Anthropic habla su API; el resto (FreeLLMAPI, OpenAI, Gemini, OpenRouter y
 * cualquier compatible, incluido Ollama en `/v1`) habla `/chat/completions`.
 * `LLM_BASE_URL` solo aplica a FreeLLMAPI: en Docker el servicio se llama
 * `freellmapi` y fuera de Docker apunta al host.
 */
export function resolveLlmConfig(llm: CredentialValues, env: NodeJS.ProcessEnv = process.env): ResolvedLlmConfig {
  const provider = LLM_PROVIDERS.find((p) => p.id === llm.provider);
  if (!provider) throw new LlmError(400, "Configura el asistente (LLM) en Ajustes > Asistente.");
  const envBaseUrl = provider.id === "freellmapi" ? env.LLM_BASE_URL : undefined;
  const baseUrl = (llm.baseUrl || envBaseUrl || provider.defaultBaseUrl || "").replace(/\/+$/, "");
  if (!baseUrl) throw new LlmError(400, "Falta la URL base del asistente en Ajustes > Asistente.");
  const model = (llm.model ?? "").trim();
  if (!model) throw new LlmError(400, "Falta el modelo del asistente en Ajustes > Asistente.");
  if (provider.keyRequired && !llm.apiKey) {
    throw new LlmError(400, "Este proveedor necesita una API key (Ajustes > Asistente).");
  }
  return {
    provider,
    protocol: provider.auth === "anthropic" ? "anthropic" : "openai",
    baseUrl,
    model,
    ...(llm.apiKey ? { apiKey: llm.apiKey } : {}),
  };
}

export function llmHeaders(config: ResolvedLlmConfig, accept = "application/json"): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: accept };
  if (!config.apiKey) return headers;
  if (config.protocol === "anthropic") {
    headers["x-api-key"] = config.apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }
  return headers;
}

/** Mensaje de error del proveedor, recortado y sin la clave. */
export function providerErrorMessage(data: unknown): string {
  if (!data || typeof data !== "object") return "";
  const error = (data as { error?: unknown }).error;
  if (typeof error === "string") return error.slice(0, 200);
  if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string") {
    return (error as { message: string }).message.slice(0, 200);
  }
  return "";
}

/** Argumentos de una herramienta: objeto, o JSON en texto; si no se puede leer, vacíos. */
export function parseToolArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string" && raw.trim() !== "") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // JSON inválido: el modelo recibe la herramienta con argumentos vacíos y el esquema lo rechaza.
    }
  }
  return {};
}
