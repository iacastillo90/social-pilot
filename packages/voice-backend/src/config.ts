import { z } from 'zod';

import { KOKORO_VOICE_NAMES } from './tts/sherpa-kokoro.js';
import { STT_ENGINES, WHISPER_MODELS, WHISPER_RUNNERS, type VoiceBackendConfig } from './types.js';
import { loadConfig as loadCoreConfig } from '@social-pilot/core';

const blankToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : typeof value === 'string' ? value.trim() : value;

/** Variables del motor de transcripción. Whisper sigue por defecto; Parakeet exige la carpeta del modelo. */
const SttEngineEnv = z
  .object({
    STT_ENGINE: z.preprocess(blankToUndefined, z.enum(STT_ENGINES).optional()),
    STT_MODEL_DIR: z.preprocess(blankToUndefined, z.string().optional()),
    STT_THREADS: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(16).optional()),
  })
  .refine((env) => env.STT_ENGINE !== 'parakeet' || env.STT_MODEL_DIR, {
    message: 'STT_ENGINE=parakeet necesita STT_MODEL_DIR con la carpeta del modelo.',
    path: ['STT_MODEL_DIR'],
  });

function parseSttEngineEnv(): Partial<VoiceBackendConfig['stt']> {
  const parsed = SttEngineEnv.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`Configuración de transcripción inválida (${issues}). STT_ENGINE acepta: ${STT_ENGINES.join(', ')}.`);
  }
  const out: Partial<VoiceBackendConfig['stt']> = {};
  if (parsed.data.STT_ENGINE) out.engine = parsed.data.STT_ENGINE;
  if (parsed.data.STT_MODEL_DIR) out.parakeetDir = parsed.data.STT_MODEL_DIR;
  if (parsed.data.STT_THREADS) out.numThreads = parsed.data.STT_THREADS;
  return out;
}

/**
 * Variables del motor de voz. Sin TTS_ENGINE sigue Piper; `speech-server` lo resuelve
 * `speechServerFromEnv` y cualquier otro valor deja Piper, como antes. Kokoro exige la carpeta
 * del modelo y, si se da, una voz en español del modelo.
 */
const TtsEngineEnv = z
  .object({
    TTS_ENGINE: z.preprocess((value) => {
      const engine = blankToUndefined(value);
      return typeof engine === 'string' ? engine.toLowerCase() : engine;
    }, z.string().optional()),
    TTS_MODEL_DIR: z.preprocess(blankToUndefined, z.string().optional()),
    TTS_VOICE: z.preprocess(blankToUndefined, z.string().optional()),
    TTS_SPEED: z.preprocess(blankToUndefined, z.coerce.number().min(0.5).max(2).optional()),
    TTS_THREADS: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(16).optional()),
  })
  .refine((env) => env.TTS_ENGINE !== 'kokoro' || env.TTS_MODEL_DIR, {
    message: 'TTS_ENGINE=kokoro necesita TTS_MODEL_DIR con la carpeta del modelo.',
    path: ['TTS_MODEL_DIR'],
  })
  .refine(
    (env) => env.TTS_ENGINE !== 'kokoro' || !env.TTS_VOICE || (KOKORO_VOICE_NAMES as string[]).includes(env.TTS_VOICE),
    { message: `voz de Kokoro desconocida; en español: ${KOKORO_VOICE_NAMES.join(', ')}.`, path: ['TTS_VOICE'] },
  );

function parseTtsEngineEnv(): Partial<VoiceBackendConfig['tts']> {
  const parsed = TtsEngineEnv.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`Configuración de voz inválida (${issues}).`);
  }
  if (parsed.data.TTS_ENGINE !== 'kokoro') return {};
  const out: Partial<VoiceBackendConfig['tts']> = { engine: 'kokoro', modelDir: parsed.data.TTS_MODEL_DIR as string };
  if (parsed.data.TTS_VOICE) out.kokoroVoice = parsed.data.TTS_VOICE;
  if (parsed.data.TTS_SPEED) out.rate = parsed.data.TTS_SPEED;
  if (parsed.data.TTS_THREADS) out.numThreads = parsed.data.TTS_THREADS;
  return out;
}

const DEFAULT_CONFIG: VoiceBackendConfig = {
  stt: {
    engine: 'whisper-cpp',
    runner: 'server',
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

/** Un valor vacío usa el valor por defecto; uno desconocido falla en vez de elegir otro sin avisar. */
function parseChoice<T extends string>(name: string, choices: readonly T[]): T | undefined {
  const value = process.env[name]?.trim();
  if (!value) return undefined;
  const choice = choices.find((item) => item === value);
  if (!choice) throw new Error(`${name} inválido: "${value}". Valores posibles: ${choices.join(', ')}.`);
  return choice;
}

export function loadVoiceConfig(overrides?: Partial<VoiceBackendConfig>): VoiceBackendConfig {
  const coreConfig = loadCoreConfig() as Record<string, unknown>;
  
  const coreLogLevel = coreConfig.logLevel as VoiceBackendConfig['logLevel'] | undefined;
  const sttEnv: Partial<VoiceBackendConfig['stt']> = parseSttEngineEnv();
  const model = parseChoice('WHISPER_MODEL', WHISPER_MODELS);
  if (model) sttEnv.model = model;
  const runner = parseChoice('WHISPER_ENGINE', WHISPER_RUNNERS);
  if (runner) sttEnv.runner = runner;
  if (process.env.WHISPER_SERVER_BIN) sttEnv.serverBinaryPath = process.env.WHISPER_SERVER_BIN;
  if (process.env.WHISPER_MODELS_DIR) sttEnv.modelsDir = process.env.WHISPER_MODELS_DIR;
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
  Object.assign(ttsEnv, parseTtsEngineEnv());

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
