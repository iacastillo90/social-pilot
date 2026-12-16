/**
 * Protocolo entre los clientes de voz (ESP32-S3 y micrófono del dashboard) y
 * el servidor. JSON para el control y binario para el audio PCM16 mono.
 *
 * Versiones:
 * - 0 (sin `protocol` en `auth`): turnos con `audio_start` → binario → `audio_end`;
 *   el servidor responde `transcription`, `response_text` y después el audio.
 * - 1: además, estados (`state`), texto en streaming (`response_delta`), voz
 *   frase por frase mientras el modelo escribe, herramientas, permisos,
 *   métricas, detección de voz en el servidor (`audio_start` con `vad: true`)
 *   y barge-in con `audio_stop`.
 */

export const PROTOCOL_VERSION = 1;
export const PROTOCOL_FEATURES = ['vad', 'stream_tts', 'confirm', 'metrics', 'announce', 'approvals'] as const;

export type SupportedLanguage = 'es-AR' | 'en-US';

export type VoiceState = 'idle' | 'listening' | 'thinking' | 'speaking';

/** Mensajes que el cliente envía al servidor (JSON). */
export type ClientMessage =
  | {
      type: 'auth';
      token: string;
      deviceId: string;
      firmware?: string;
      protocol?: number;
      /** Solo con un pase del dashboard: sigue esa conversación del chat. */
      conversationId?: string;
    }
  | { type: 'wake_word_detected'; model?: string; confidence?: number }
  | {
      type: 'audio_start';
      sampleRate: number;
      format: 'pcm16' | 'opus';
      /** v1: el cliente manda audio continuo y el servidor detecta cuándo termina cada frase. */
      vad?: boolean;
    }
  | { type: 'audio_end' }
  /** v1: respuesta explícita (botón) a una acción que pide permiso. */
  | { type: 'confirm'; decision: 'approve' | 'reject' }
  /** v1: corta lo que el asistente esté haciendo o diciendo. */
  | { type: 'cancel' }
  /** v1, solo dispositivos con token propio: aprueba o rechaza la acción de la cola que se le avisó. */
  | { type: 'decide_pending'; id: string; decision: 'approve' | 'reject'; payloadHash: string }
  | { type: 'ping' };

/** Métricas de latencia de un turno, en milisegundos desde que la persona dejó de hablar. */
export type TurnMetrics = {
  sttMs: number;
  firstTextMs: number | null;
  firstAudioMs: number | null;
  totalMs: number;
  /** Trozos de audio transcritos mientras la persona hablaba. */
  sttChunks: number;
};

/** Mensajes que el servidor envía al cliente (JSON). */
export type ServerMessage =
  | { type: 'auth_ok'; sessionId: string; protocol?: number; features?: readonly string[] }
  | { type: 'auth_error'; reason: string }
  | { type: 'ready' }
  | { type: 'state'; state: VoiceState }
  | { type: 'transcription'; text: string; confidence: number }
  | { type: 'conversation'; id: string }
  | { type: 'response_delta'; text: string }
  | { type: 'response_text'; text: string }
  | { type: 'tool'; id: string; name: string; status: 'running' | 'ok' | 'error' }
  | { type: 'confirmation_required'; tool: string; args: Record<string, unknown> }
  | { type: 'audio_start'; sampleRate: number; format: 'pcm16' }
  | { type: 'audio_end' }
  /** v1: dejar de reproducir ya (la persona interrumpió). */
  | { type: 'audio_stop' }
  | ({ type: 'metrics' } & TurnMetrics)
  /** v1: aviso que el asistente dice por su cuenta (un recordatorio que venció); el audio sigue. */
  | { type: 'announce'; id: string; text: string }
  /**
   * v1, solo dispositivos con token propio: acciones de la cola que esperan a un
   * humano y la más vieja (la que el botón aprueba). Se manda al entrar y cuando cambia.
   */
  | {
      type: 'pending';
      count: number;
      action: { id: string; type: string; summary: string; payloadHash: string } | null;
    }
  | { type: 'pending_result'; id: string; status: 'approved' | 'rejected' }
  | { type: 'pong' }
  | { type: 'error'; code: string; message: string };

/** Estado de la sesión de un cliente conectado. */
export interface DeviceSession {
  id: string;
  deviceId: string;
  authenticated: boolean;
  /** Quién se conectó: un dispositivo con su token o el dashboard con un pase. */
  client: 'device' | 'dashboard';
  /** Versión del protocolo que habla el cliente. */
  protocol: number;
  /** Conversación del asistente; por defecto, una por conexión. */
  conversationId: string;
  /** Audio acumulado del turno en curso. */
  audioBuffer: Buffer[];
  audioFormat: 'pcm16' | 'opus' | null;
  sampleRate: number;
  connectedAt: string;
}
