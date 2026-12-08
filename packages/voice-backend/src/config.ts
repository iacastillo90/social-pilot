import type { VoiceBackendConfig } from './types.js';
import { loadConfig as loadCoreConfig } from '@social-pilot/core';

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
    voice: 'es_ES-sharvard-medium',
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
  const coreOverrides: Partial<VoiceBackendConfig> = {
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