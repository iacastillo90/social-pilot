import path from 'node:path';

import type { VoiceBackendConfig } from '../types.js';

type SttConfig = VoiceBackendConfig['stt'];

export const DEFAULT_TIMEOUT_MS = 120_000;

/** Ruta explícita si la hay; si no, `ggml-<modelo>.bin` dentro de la carpeta de modelos. */
export function resolveModelPath(config: SttConfig): string {
  const explicit = config.modelPath || process.env.WHISPER_MODEL_PATH;
  if (explicit) return explicit;
  const modelsDir = config.modelsDir || process.env.WHISPER_MODELS_DIR;
  if (modelsDir) return path.join(modelsDir, `ggml-${config.model}.bin`);
  throw new Error('Falta el modelo de Whisper: define WHISPER_MODEL_PATH, o WHISPER_MODELS_DIR con WHISPER_MODEL.');
}

export function languageCode(language: string): string {
  if (language.startsWith('es')) return 'es';
  if (language.startsWith('en')) return 'en';
  return language;
}

export function abortError(): Error {
  const error = new Error('Transcripción cancelada');
  error.name = 'AbortError';
  return error;
}
