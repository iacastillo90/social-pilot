/**
 * Cliente LLM compartido. La implementación vive en `@social-pilot/assistant` para
 * que el dashboard, la API y el backend de voz usen la misma configuración de
 * Ajustes. Este módulo se mantiene como re-export para no romper imports.
 */
export {
  LlmError,
  createLlmClient,
  parseJsonFromText,
  testLlmConnection,
  type LlmClient,
  type LlmClientDeps,
  type LlmConnectionResult,
  type LlmRequest,
  type LlmResponse,
} from "@social-pilot/assistant";
