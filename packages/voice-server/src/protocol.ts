/**
 * Protocolo de mensajes entre el dispositivo ESP32-S3 y el servidor de voz.
 * Formato: JSON por cada mensaje de texto, binario para chunks de audio.
 */

export type SupportedLanguage = 'es-AR' | 'en-US';

/** Mensajes que el dispositivo envía al servidor (JSON). */
export type ClientMessage =
  | { type: 'auth'; token: string; deviceId: string; firmware?: string }
  | { type: 'wake_word_detected'; model?: string; confidence?: number }
  | { type: 'audio_start'; sampleRate: number; format: 'pcm16' | 'opus' }
  | { type: 'audio_end' }
  | { type: 'ping' };

/** Mensajes que el servidor envía al dispositivo (JSON). */
export type ServerMessage =
  | { type: 'auth_ok'; sessionId: string }
  | { type: 'auth_error'; reason: string }
  | { type: 'ready' }
  | { type: 'transcription'; text: string; confidence: number }
  | { type: 'intent'; intent: string; entities: Record<string, string> }
  | { type: 'response_text'; text: string }
  | { type: 'audio_start'; sampleRate: number; format: 'pcm16' }
  | { type: 'audio_end' }
  | { type: 'pong' }
  | { type: 'error'; code: string; message: string };

/** Estado de la sesión de un dispositivo conectado. */
export interface DeviceSession {
  id: string;
  deviceId: string;
  authenticated: boolean;
  /** Audio acumulado desde `audio_start` hasta `audio_end`. */
  audioBuffer: Buffer[];
  audioFormat: 'pcm16' | 'opus' | null;
  sampleRate: number;
  connectedAt: string;
}
