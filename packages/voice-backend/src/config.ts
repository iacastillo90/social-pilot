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
    voice: 'es_AR-daniela-high',
    rate: 1.0,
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

  if (coreOverrides.mcp) result.mcp = { ...DEFAULT_CONFIG.mcp, ...coreOverrides.mcp };
  if (coreOverrides.logLevel) result.logLevel = coreOverrides.logLevel;
  
  // Apply user overrides
  if (overrides) {
    if (overrides.stt) result.stt = { ...result.stt, ...overrides.stt };
    if (overrides.tts) result.tts = { ...result.tts, ...overrides.tts };
    if (overrides.mcp) result.mcp = { ...result.mcp, ...overrides.mcp };
    if (overrides.audio) result.audio = { ...result.audio, ...overrides.audio };
    if (overrides.wakeWord) result.wakeWord = { ...result.wakeWord, ...overrides.wakeWord };
    if (overrides.logLevel) result.logLevel = overrides.logLevel;
  }
  
  return result;
}
