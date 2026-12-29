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
 *   y barge-in con `audio_stop`. Un equipo que declara `capabilities` en `auth`
 *   recibe además órdenes (`device_command`, para las herramientas del equipo)
 *   y la lista de los próximos recordatorios (`reminders`) para avisar aunque
 *   se quede sin conexión.
 */

export const PROTOCOL_VERSION = 1;
export const PROTOCOL_FEATURES = ['vad', 'stream_tts', 'confirm', 'metrics', 'announce', 'approvals', 'device', 'reminders'] as const;

/** Lo que un equipo puede declarar que sabe hacer. Lo demás se ignora. */
export const DEVICE_CAPABILITIES = ['volume', 'brightness', 'display', 'offline_reminders', 'camera'] as const;
export type DeviceCapability = (typeof DEVICE_CAPABILITIES)[number];

/** Órdenes que el servidor le manda a un equipo (las herramientas del equipo). */
export type DeviceCommandName =
  | 'set_volume'
  | 'set_brightness'
  | 'status'
  /** Con `camera`: sacar una foto. Solo sale después de que la persona lo pida hablando. */
  | 'take_photo'
  /** Con `camera`: encender o apagar el saludo por cara. Ídem. */
  | 'set_face_greeting';

/** Tope de la foto de un `take_photo`: en base64 entra en un mensaje de 256 KB. */
export const MAX_VOICE_PHOTO_BYTES = 160 * 1024;

/** Una vez que va a sonar un recordatorio, como la guarda el equipo. */
export type DeviceReminder = {
  /** `<recordatorio>@<hora ISO>`: el equipo lo devuelve igual en `fired`. */
  id: string;
  /** Segundos desde 1970 (UTC). */
  at: number;
  text: string;
};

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
      /** v1, solo equipos: lo que sabe hacer (ver DEVICE_CAPABILITIES). */
      capabilities?: string[];
      /** v1, solo equipos: ids de recordatorios que sonaron sin conexión desde la última vez. */
      fired?: string[];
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
  /** v1: respuesta a un `device_command` con el mismo id. */
  | { type: 'device_result'; id: string; ok: boolean; result?: Record<string, unknown>; error?: string }
  | { type: 'ping' };

/** Métricas de latencia de un turno, en milisegundos desde que la persona dejó de hablar. */
export type TurnMetrics = {
  sttMs: number;
  firstTextMs: number | null;
  firstAudioMs: number | null;
  /**
   * Hasta que quedó sintetizada toda la respuesta. No cuenta lo que se esperó a
   * que sonara lo anterior ni el resto de la reproducción.
   */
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
  /** `continued`: incluye la frase anterior, que quedó sin responder porque la persona siguió hablando. */
  | { type: 'transcription'; text: string; confidence: number; continued?: true }
  | { type: 'conversation'; id: string }
  | { type: 'response_delta'; text: string }
  | { type: 'response_text'; text: string }
  | { type: 'tool'; id: string; name: string; status: 'running' | 'ok' | 'error' }
  | { type: 'confirmation_required'; tool: string; args: Record<string, unknown> }
  | { type: 'audio_start'; sampleRate: number; format: 'pcm16' }
  /** No viene más audio de este turno; el equipo todavía puede estar reproduciendo. */
  | { type: 'audio_end' }
  /** v1: dejar de reproducir ya (la persona interrumpió). */
  | { type: 'audio_stop' }
  | ({ type: 'metrics' } & TurnMetrics)
  /** v1: aviso que el asistente dice por su cuenta; el audio sigue. `reminderId`: qué recordatorio es, si es uno. */
  | { type: 'announce'; id: string; text: string; reminderId?: string }
  /**
   * v1, solo dispositivos con token propio: acciones de la cola que esperan a un
   * humano y la más vieja (la que el botón aprueba). Se manda al entrar y cuando cambia.
   */
  | {
      type: 'pending';
      count: number;
      action: { id: string; type: string; summary: string; payloadHash: string } | null;
    }
  /** La decisión quedó registrada y, si se ejecutó al aprobar, otra vez con cómo terminó. */
  | { type: 'pending_result'; id: string; status: 'approved' | 'rejected' | 'executed' | 'failed' | 'uncertain' | 'not_started' }
  /** v1, equipos con capacidades: una orden de una herramienta del equipo; responde `device_result`. */
  | { type: 'device_command'; id: string; name: DeviceCommandName; args: Record<string, unknown> }
  /**
   * v1, equipos con `offline_reminders`: los próximos recordatorios y la hora del
   * servidor (segundos desde 1970). Reemplaza la lista anterior; se manda al entrar y cuando cambia.
   */
  | { type: 'reminders'; now: number; items: DeviceReminder[] }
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
  /** Lo que el equipo declaró que sabe hacer (vacío para el dashboard y el protocolo 0). */
  capabilities: DeviceCapability[];
  /** Conversación del asistente; por defecto, una por conexión. */
  conversationId: string;
  /** Audio acumulado del turno en curso. */
  audioBuffer: Buffer[];
  audioFormat: 'pcm16' | 'opus' | null;
  sampleRate: number;
  connectedAt: string;
}
