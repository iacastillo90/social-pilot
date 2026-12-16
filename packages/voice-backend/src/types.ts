import type { MCPClientConfig } from '@social-pilot/assistant';

export type SupportedLanguage = 'es-AR' | 'en-US' | 'es-ES';

export interface VoiceBackendConfig {
  /** Configuración de STT */
  stt: {
    /** Motor: 'whisper-cpp' (usa whisper.cpp) */
    engine: 'whisper-cpp';
    /** Modelo de Whisper: 'tiny', 'base', 'small', 'medium', 'large' */
    model: 'tiny' | 'base' | 'small' | 'medium' | 'large';
    /** Idioma para transcripción */
    language: SupportedLanguage;
    /** Ruta al modelo whisper.cpp (default: env WHISPER_MODEL_PATH) */
    modelPath?: string;
    /** Ruta al binario whisper.cpp (default: env WHISPER_CPP_BIN o `whisper-cli`) */
    binaryPath?: string;
    /** Tiempo máximo de una transcripción en ms (default 120000) */
    timeoutMs?: number;
    /** Umbral de silencio para detener grabación (0-1) */
    silenceThreshold?: number;
    /** Duración máxima de grabación en segundos */
    maxRecordingSeconds?: number;
  };

  /** Configuración de TTS */
  tts: {
    /** Motor: 'piper' (usa piper binary) */
    engine: 'piper';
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