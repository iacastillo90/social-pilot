import type { MCPClientConfig } from '@social-pilot/assistant';

export type SupportedLanguage = 'es-AR' | 'en-US' | 'es-ES';

export const WHISPER_MODELS = ['base', 'small', 'large-v3-turbo-q5_0'] as const;
export type WhisperModel = (typeof WHISPER_MODELS)[number];

export const WHISPER_RUNNERS = ['server', 'cli'] as const;
export type WhisperRunner = (typeof WHISPER_RUNNERS)[number];

/** Motores de transcripción: whisper.cpp (default) o Parakeet TDT sobre sherpa-onnx (opcional). */
export const STT_ENGINES = ['whisper-cpp', 'parakeet'] as const;
export type SttEngine = (typeof STT_ENGINES)[number];

/** Motores de voz en el proceso: Piper (default) o Kokoro sobre sherpa-onnx (opcional). */
export const TTS_ENGINES = ['piper', 'kokoro'] as const;
export type TtsEngine = (typeof TTS_ENGINES)[number];

export interface VoiceBackendConfig {
  /** Configuración de STT */
  stt: {
    /** Motor: 'whisper-cpp' (default) o 'parakeet' (Parakeet TDT en sherpa-onnx-node, dependencia opcional) */
    engine: SttEngine;
    /** Carpeta del modelo Parakeet con encoder, decoder, joiner (.onnx) y tokens.txt (env STT_MODEL_DIR) */
    parakeetDir?: string;
    /** Hilos de sherpa-onnx para Parakeet (env STT_THREADS, default 2) */
    numThreads?: number;
    /** Proceso: 'server' deja el modelo cargado; 'cli' lo carga en cada trozo (default 'server') */
    runner?: WhisperRunner;
    /** Modelo de Whisper (default 'base') */
    model: WhisperModel;
    /** Idioma para transcripción */
    language: SupportedLanguage;
    /** Ruta al modelo whisper.cpp (default: env WHISPER_MODEL_PATH); gana sobre `model` */
    modelPath?: string;
    /** Carpeta con `ggml-<model>.bin` (default: env WHISPER_MODELS_DIR) */
    modelsDir?: string;
    /** Ruta al binario whisper.cpp (default: env WHISPER_CPP_BIN o `whisper-cli`) */
    binaryPath?: string;
    /** Ruta a whisper-server (default: env WHISPER_SERVER_BIN o `whisper-server`) */
    serverBinaryPath?: string;
    /** Tiempo máximo de una transcripción en ms (default 120000) */
    timeoutMs?: number;
    /** Umbral de silencio para detener grabación (0-1) */
    silenceThreshold?: number;
    /** Duración máxima de grabación en segundos */
    maxRecordingSeconds?: number;
  };

  /** Configuración de TTS */
  tts: {
    /** Motor: 'piper' (binario de Piper, default) o 'kokoro' (Kokoro v1.0 en sherpa-onnx-node, dependencia opcional) */
    engine: TtsEngine;
    /** Carpeta del modelo Kokoro con model*.onnx, voices.bin, tokens.txt y un lexicon*.txt (env TTS_MODEL_DIR) */
    modelDir?: string;
    /** Voz de Kokoro en español: ef_dora (default), em_alex o em_santa (env TTS_VOICE) */
    kokoroVoice?: string;
    /** Hilos de sherpa-onnx para Kokoro (env TTS_THREADS, default 2) */
    numThreads?: number;
    /** Voz de Piper (ej: 'es_ES-sharvard-medium') */
    voice: string;
    /** Ruta al binary de piper */
    piperPath?: string;
    /** Directorio de modelos de Piper */
    modelsDir?: string;
    /** Velocidad de habla (0.5 - 2.0) */
    rate?: number;
  };

  /** Servidor MCP con las herramientas del asistente. */
  mcp: MCPClientConfig;

  /** Audio input */
  audio: {
    /** Sample rate (default: 16000) */
    sampleRate: number;
    /** Canales (default: 1) */
    channels: number;
    /** Device ID para grabación (opcional) */
    deviceId?: string;
  };

  /** Wake word (para Capa 3) */
  wakeWord?: {
    enabled: boolean;
    /** Modelo de wake word (ej: 'hey_jarvis', 'ok_google') */
    model?: string;
    /** Sensibilidad (0-1) */
    sensitivity?: number;
  };

  /** Logging */
  logLevel?: 'debug' | 'info' | 'warn' | 'error';
}

export interface STTResult {
  text: string;
  confidence: number;
  language: string;
  isFinal: boolean;
}

/** Fragmento de audio sintetizado: PCM 16-bit mono en el sample rate del modelo. */
export interface TTSAudioChunk {
  pcm: Buffer;
  sampleRate: number;
}

export interface TTSResult {
  sampleRate: number;
  bytes: number;
  duration: number;
}

export type VoiceBackendEvent =
  | { type: 'stt_result'; result: STTResult }
  | { type: 'tool_call'; tool: string; args: Record<string, unknown> }
  | { type: 'tool_result'; tool: string; result: string }
  | { type: 'confirmation_required'; tool: string; args: Record<string, unknown> }
  | { type: 'llm_response'; response: string }
  | { type: 'tts_started' }
  | { type: 'tts_finished'; bytes: number; sampleRate: number }
  | { type: 'error'; message: string }
  | { type: 'wake_word_detected' };

export type EventCallback = (event: VoiceBackendEvent) => void;