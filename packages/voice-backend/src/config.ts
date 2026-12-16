import type { VoiceBackendConfig } from './types.js';
import {
  LLM_PROVIDERS,
  loadConfig as loadCoreConfig,
  type CredentialsStore,
} from '@social-pilot/core';

const DEFAULT_CONFIG: VoiceBackendConfig = {
  stt: {
    engine: 'whisper-cpp',
    model: 'base',
    language: 'es-AR',
    silenceThreshold: 0.01,
    maxRecordingSeconds: 30,
  },
  tts: {
    engine: 'piper',
    voice: 'es_AR-daniela-high',
    rate: 1.0,
  },
  llm: {
    provider: 'ollama',
    model: 'llama3.2',
    baseUrl: 'http://localhost:11434',
    temperature: 0.7,
    systemPrompt: `Eres un asistente de voz para gestionar LinkedIn. Puedes:
- Consultar cupos disponibles
- Crear borradores de posts, mensajes y perfil
- Listar acciones pendientes
- Ejecutar acciones aprobadas
- Rechazar acciones

Siempre responde en español argentino (rioplatense), de forma cálida y directa.
Usa las herramientas MCP cuando el usuario pida algo que requiera acción.
Si no estás seguro, pregunta. No inventes resultados.`,
  },
  mcp: {
    transport: 'stdio',
    stdioCommand: 'social-pilot-mcp',
    stdioArgs: [],
  },
  audio: {
    sampleRate: 16000,
    channels: 1,
  },
  logLevel: 'info',
};

export function loadVoiceConfig(overrides?: Partial<VoiceBackendConfig>): VoiceBackendConfig {
  const coreConfig = loadCoreConfig() as Record<string, unknown>;
  
  const coreLogLevel = coreConfig.logLevel as VoiceBackendConfig['logLevel'] | undefined;
  const sttEnv: Partial<VoiceBackendConfig['stt']> = {};
  if (process.env.WHISPER_CPP_BIN) sttEnv.binaryPath = process.env.WHISPER_CPP_BIN;
  if (process.env.WHISPER_MODEL_PATH) sttEnv.modelPath = process.env.WHISPER_MODEL_PATH;
  const whisperTimeout = Number(process.env.WHISPER_TIMEOUT_MS);
  if (Number.isInteger(whisperTimeout) && whisperTimeout > 0) sttEnv.timeoutMs = whisperTimeout;

  const ttsEnv: Partial<VoiceBackendConfig['tts']> = {};
  if (process.env.PIPER_BIN) ttsEnv.piperPath = process.env.PIPER_BIN;
  if (process.env.PIPER_MODELS_DIR) ttsEnv.modelsDir = process.env.PIPER_MODELS_DIR;
  if (process.env.PIPER_VOICE) ttsEnv.voice = process.env.PIPER_VOICE;
  const piperRate = Number(process.env.PIPER_RATE);
  if (Number.isFinite(piperRate) && piperRate > 0) ttsEnv.rate = piperRate;

  const coreOverrides: Partial<VoiceBackendConfig> = {
    stt: { ...DEFAULT_CONFIG.stt, ...sttEnv },
    tts: { ...DEFAULT_CONFIG.tts, ...ttsEnv },
    mcp: {
      transport: ((coreConfig.mcpTransport as string) ?? 'stdio') as VoiceBackendConfig['mcp']['transport'],
      httpUrl: (coreConfig.mcpHttpUrl as string) ?? undefined,
      stdioCommand: (coreConfig.mcpStdioCommand as string) ?? 'social-pilot-mcp',
      stdioArgs: [],
    },
    logLevel: coreLogLevel ?? 'info',
  };
  
  const result: VoiceBackendConfig = { ...DEFAULT_CONFIG };
  
  // Apply core config overrides
  if (coreOverrides.stt) result.stt = { ...DEFAULT_CONFIG.stt, ...coreOverrides.stt };
  if (coreOverrides.tts) result.tts = { ...DEFAULT_CONFIG.tts, ...coreOverrides.tts };

  if (coreOverrides.llm) result.llm = { ...DEFAULT_CONFIG.llm, ...coreOverrides.llm };
  if (coreOverrides.mcp) result.mcp = { ...DEFAULT_CONFIG.mcp, ...coreOverrides.mcp };
  if (coreOverrides.logLevel) result.logLevel = coreOverrides.logLevel;
  
  // Apply user overrides
  if (overrides) {
    if (overrides.stt) result.stt = { ...result.stt, ...overrides.stt };
    if (overrides.tts) result.tts = { ...result.tts, ...overrides.tts };
    if (overrides.llm) result.llm = { ...result.llm, ...overrides.llm };
    if (overrides.mcp) result.mcp = { ...result.mcp, ...overrides.mcp };
    if (overrides.audio) result.audio = { ...result.audio, ...overrides.audio };
    if (overrides.wakeWord) result.wakeWord = { ...result.wakeWord, ...overrides.wakeWord };
    if (overrides.logLevel) result.logLevel = overrides.logLevel;
  }
  
  return result;
}

/**
 * Aplica el asistente configurado en Ajustes sobre la configuración de voz.
 * Si no hay nada guardado, conserva el fallback (Ollama local). Traduce el
 * proveedor del catálogo al protocolo que habla `LLMService`: Anthropic usa su
 * API; el resto (FreeLLMAPI, OpenAI, Gemini, OpenRouter, custom) usa
 * `/chat/completions` compatible con OpenAI.
 */
export async function resolveVoiceLlmConfig(
  credentials: CredentialsStore,
  fallback: VoiceBackendConfig['llm'],
): Promise<VoiceBackendConfig['llm']> {
  const llm = (await credentials.read()).llm;
  const provider = LLM_PROVIDERS.find((p) => p.id === llm.provider);
  if (!provider) return fallback;

  const envBaseUrl = provider.id === 'freellmapi' ? process.env.LLM_BASE_URL : undefined;
  const baseUrl = (llm.baseUrl || envBaseUrl || provider.defaultBaseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) return fallback;

  const model = llm.model?.trim() || fallback.model;
  return {
    ...fallback,
    provider: provider.auth === 'anthropic' ? 'anthropic' : 'openai',
    baseUrl,
    model,
    keyRequired: provider.keyRequired,
    auth: provider.auth,
    ...(llm.apiKey ? { apiKey: llm.apiKey } : {}),
  };
}