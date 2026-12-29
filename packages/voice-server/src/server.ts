import http from 'node:http';

import { WebSocketServer, WebSocket } from 'ws';
import type { RawData } from 'ws';
import { isJpegBase64, isValidConversationId, type ChatImage, type ToolProvider, type TurnEvent } from '@social-pilot/assistant';
import { createLogger, isOriginAllowed, runsOnApproval, safeTokenEqual, type ActionType, type Logger } from '@social-pilot/core';

import { matchCameraIntent, type CameraIntent } from './camera-intents.js';
import { createDeviceTools } from './device-tools.js';
import { systemClock, type Clock } from './playback.js';
import {
  DEVICE_CAPABILITIES,
  MAX_VOICE_PHOTO_BYTES,
  PROTOCOL_FEATURES,
  PROTOCOL_VERSION,
  type ClientMessage,
  type DeviceCapability,
  type DeviceCommandName,
  type DeviceReminder,
  type DeviceSession,
  type ServerMessage,
  type TurnMetrics,
  type VoiceState,
} from './protocol.js';
import { SpeechQueue } from './speech.js';
import { DEFAULT_FILLER_DELAY_MS, FillerPhrases, WorkingFiller, type WorkingFillerConfig } from './filler.js';
import { matchQuickIntent, sayDate, sayTime, sayVolume, type QuickIntent, type QuickIntentsConfig } from './quick-intents.js';
import { ChunkedTranscriber } from './transcriber.js';
import { approvalPrompt, type DeviceApprovals, type PendingSummary as DevicePending } from './approvals.js';
import { SILERO_SAMPLE_RATE, type SileroModel } from './silero.js';
import { EnergyVad, SileroVad, type VadOptions, type VoiceDetector } from './vad.js';
import { Semaphore } from './limit.js';

/** Formatos de audio que el servidor sabe decodificar hoy. */
const SUPPORTED_FORMATS = ['pcm16'] as const;
const MIN_SAMPLE_RATE = 8000;
const MAX_SAMPLE_RATE = 48000;
/** Sacar una foto incluye abrir la cámara y, la primera vez, dar el permiso. */
const CAMERA_TIMEOUT_MS = 15_000;
/** Volver a hablar antes de esto, contado desde el fin de la frase, se toma como la misma frase. */
const CONTINUATION_MS = 3000;
/** Recordatorios que un equipo guarda y que puede informar como sonados sin conexión. */
const MAX_DEVICE_REMINDERS = 16;
/** Largo del texto de un recordatorio en el equipo (lo usa para registrarlo; sin conexión suena una campana). */
const MAX_REMINDER_TEXT = 60;
/**
 * Un aviso o una respuesta que ya está entera se sintetiza en trozos largos:
 * uno corto entra en una sola síntesis y uno largo no se genera todo de golpe.
 */
const WHOLE_TEXT_SPLIT = { minChars: 240, maxChars: 480 };

/** Opciones de un turno: `signal` se aborta si la persona vuelve a hablar o se desconecta. */
export type TurnOptions = { signal: AbortSignal };

export type RespondOptions = TurnOptions & {
  /** Texto del modelo a medida que lo escribe (solo protocolo v1). */
  onText?: (delta: string) => void;
  /** Herramientas y permisos del turno (solo protocolo v1). */
  onEvent?: (event: TurnEvent) => void;
  /** Respuesta explícita a una acción que pidió permiso. */
  confirmation?: 'approve' | 'reject';
  /** Herramientas del equipo conectado (volumen, brillo, estado), solo en sus turnos. */
  tools?: ToolProvider;
  /** La foto que la persona pidió sacar en esta frase. No se guarda. */
  images?: readonly ChatImage[];
};

/** Una vez que va a sonar un recordatorio (como la da el planificador). */
export type UpcomingReminderInput = { id: string; text: string; at: string };

/** Un recordatorio que el equipo hizo sonar sin conexión. */
export type FiredReminder = { reminderId: string; at: string };

export type SpeakOptions = {
  signal: AbortSignal;
  onChunk: (chunk: { pcm: Buffer; sampleRate: number }) => void;
};

export interface VoiceServerConfig {
  port: number;
  /** Registro en JSON; por defecto uno con servicio "voice". */
  logger?: Logger | undefined;
  host?: string;
  /** Token compartido que el dispositivo envía en el mensaje `auth`. Sin token, no se valida (solo desarrollo). */
  authToken?: string | undefined;
  /**
   * Token propio de un dispositivo registrado (Ajustes > Dispositivos). Devuelve
   * su id, que pasa a ser el `deviceId` de la sesión (el que manda el equipo se ignora).
   */
  verifyDeviceToken?: (token: string, firmware: string | undefined) => Promise<{ id: string } | undefined>;
  /** Si un dispositivo sigue registrado; `dropRevoked` desconecta a los que ya no. */
  isDeviceActive?: (id: string) => Promise<boolean>;
  /** Valida un pase de corta duración (el del dashboard); devuelve true si sirve. */
  verifyTicket?: (ticket: string) => boolean;
  /**
   * `POST /transcribe`: la API manda una nota de voz (por ejemplo de Telegram) y
   * recibe el texto. Apagado si falta. `authorize` valida el pase del encabezado
   * Authorization; `run` decodifica y transcribe. Nada se guarda.
   */
  transcribeFile?: {
    authorize: (bearer: string) => boolean;
    run: (audio: Buffer, signal: AbortSignal) => Promise<string>;
  } | undefined;
  /**
   * Orígenes de navegador aceptados. El ESP32 no manda Origin y siempre entra;
   * una página web siempre lo manda, así que con la lista vacía ninguna entra.
   */
  allowedOrigins?: readonly string[];
  /** Máximo de bytes por frase (default 10 MB ≈ 5 min de PCM16 16 kHz). */
  maxAudioBytes?: number;
  /** Duración máxima de una frase en modo VAD: pasado esto se da por terminada. */
  maxUtteranceMs?: number;
  /** Hasta cuándo volver a hablar se toma como seguir la misma frase (default 3000). */
  continuationMs?: number;
  /** Audio previo al inicio detectado que se incluye en la frase (para no cortar la primera sílaba). */
  prerollMs?: number;
  /** Trozo mínimo para transcribir mientras la persona habla; 0 transcribe todo al final. */
  sttChunkMs?: number;
  /** Ajustes del detector de voz. */
  vad?: Omit<VadOptions, 'sampleRate'>;
  /** Modelo para detectar la voz a 16 kHz; sin él, o a otra frecuencia, se usa el detector por energía. */
  silero?: SileroModel | undefined;
  /** Transcribe PCM16 mono; debe respetar `signal`. */
  processAudio?: (audio: Buffer, session: DeviceSession, options: TurnOptions) => Promise<string>;
  /** Respuesta en texto (LLM + herramientas); debe respetar `signal`. */
  respond?: (text: string, session: DeviceSession, options: RespondOptions) => Promise<string>;
  /** Se llama al cerrar la conexión, para liberar el estado de la sesión. */
  onSessionEnd?: (session: DeviceSession) => void;
  /** Sintetiza texto y transmite PCM 16-bit; `signal` cancela por barge-in. */
  speak?: (text: string, session: DeviceSession, options: SpeakOptions) => Promise<void>;
  /** Audio que el equipo recibe antes de que le toque sonar (default 400 ms). */
  playbackLeadMs?: number;
  /** Reloj del servidor; solo lo cambian las pruebas y la simulación. */
  clock?: Clock;
  /** Hora real en milisegundos desde 1970, para poner en hora a los equipos. Ídem. */
  wallNow?: () => number;
  /** Latencias de cada turno (para registrarlas). */
  onMetrics?: (metrics: TurnMetrics, session: DeviceSession) => void;
  /**
   * Cola de aprobación para los dispositivos con token propio: ven qué espera y
   * lo aprueban o rechazan con el botón. Nunca crea ni cambia acciones.
   */
  approvals?: DeviceApprovals;
  /** Próximos recordatorios para los equipos que avisan sin conexión. */
  reminders?: () => Promise<UpcomingReminderInput[]>;
  /**
   * Un equipo volvió y cuenta qué recordatorios hizo sonar sin conexión (solo
   * una campana: no puede decirlos sin el servidor). Devuelve qué decirle ahora
   * o nada. Se llama antes de dar la sesión por abierta, así el aviso normal no se repite.
   */
  onRemindersFired?: (fired: FiredReminder[], session: DeviceSession) => Promise<string | null | undefined>;
  /** Cuánto se espera la respuesta del equipo a una orden (default 3 s). */
  deviceCommandTimeoutMs?: number;
  /** Tamaño máximo de un mensaje del WebSocket (default 256 KB; el audio llega en trozos chicos). */
  maxMessageBytes?: number;
  /**
   * Órdenes frecuentes que se atienden sin el modelo (hora, fecha, volumen,
   * "para"). Apagado si falta; `main` lo prende salvo con VOICE_QUICK_INTENTS=off.
   */
  quickIntents?: QuickIntentsConfig | undefined;
  /**
   * Frase corta ("Un momento, lo reviso.") si una herramienta arranca y el
   * turno todavía no dijo nada. Apagada si falta; `main` la prende salvo con VOICE_FILLER=off.
   */
  workingFiller?: WorkingFillerConfig | undefined;
  /** Tiempo para mandar `auth` después de conectar (default 10 s); pasado eso se cierra. */
  authTimeoutMs?: number;
  /** Cada cuánto se manda un ping; quien no responde al siguiente se desconecta (default 30 s, 0 lo apaga). */
  heartbeatMs?: number;
  /** Conexiones simultáneas aceptadas (default 16). */
  maxSessions?: number;
  /** Transcripciones a la vez en todo el servidor (default 2): whisper.cpp usa toda la CPU. */
  maxConcurrentTranscriptions?: number;
}

/** Límites por defecto del servidor. */
export const VOICE_LIMITS = {
  maxMessageBytes: 256 * 1024,
  authTimeoutMs: 10_000,
  heartbeatMs: 30_000,
  maxSessions: 16,
  maxConcurrentTranscriptions: 2,
} as const;

type Utterance = {
  /** Corta las transcripciones parciales si la frase se descarta. */
  controller: AbortController;
  transcriber: ChunkedTranscriber;
  bytes: number;
  startedAt: number;
  /** El último corte en una pausa se mandó a transcribir. */
  cutAtPause: boolean;
};

type SocketSession = {
  ws: WebSocket;
  session: DeviceSession;
  state: VoiceState;
  /** El cliente manda audio continuo y el servidor decide cuándo termina cada frase. */
  vadMode: boolean;
  vad?: VoiceDetector | undefined;
  preroll: Buffer[];
  prerollBytes: number;
  utterance?: Utterance | undefined;
  /**
   * Cancela el turno en curso: STT, LLM, herramientas y síntesis. Sigue en curso
   * hasta que el equipo termina de reproducir, no solo hasta que se manda el audio.
   */
  turn?: AbortController | undefined;
  /** El turno en curso ya mandó audio. */
  turnSpoke: boolean;
  /** Lo que se transcribió en el turno en curso; vacío cuando ya tiene su respuesta. */
  turnText: string;
  turnStartedAt: number;
  /** Termina cuando se sabe qué se dijo en el turno en curso (o falló la transcripción). */
  turnHeard?: Promise<void> | undefined;
  /**
   * Frases que terminaron mientras el asistente pensaba y todavía se están
   * transcribiendo. Hasta saber si dicen algo, el turno sigue pero no habla.
   */
  overlaps: Set<Utterance>;
  overlapChain: Promise<void>;
  /** Quienes esperan para hablar a que no haya nada por oír. */
  quietWaiters: Set<() => void>;
  /**
   * Frase de un turno que se cortó antes de hablar (la persona siguió
   * hablando): se suma a la siguiente para no perderla.
   */
  carryText: string;
  /** El token se está verificando (el registro de dispositivos es asíncrono). */
  authenticating?: boolean;
  /** El asistente espera un sí o un no: lo que se diga ahora es la respuesta, no un atajo. */
  confirmationOpen?: boolean;
  /** Entró con un token del registro: si se borra ahí, se lo desconecta. */
  ownToken?: boolean;
  /** Entró con el token propio de un dispositivo registrado (puede aprobar con el botón). */
  registered?: boolean;
  /** Lo último que se le avisó de la cola, para mandar solo cambios. */
  pendingKey?: string;
  /** Acciones que ya se le dijeron en voz alta. */
  pendingSpoken?: Set<string>;
  /** Las que se terminaron de decir (id y hash): solo esas se pueden aprobar para ejecutar. */
  pendingHeard?: Set<string>;
  /** La última que se le mandó. */
  pendingAction?: DevicePending;
  /** Resultados que ya se le dijeron o se le están diciendo. */
  outcomesSpeaking?: Set<string>;
  /** Respondió al último ping. */
  alive: boolean;
  /** Órdenes al equipo que esperan su `device_result`. */
  commands?: Map<string, { resolve: (result: Record<string, unknown>) => void; reject: (error: Error) => void }>;
  /** Herramientas del equipo (si declaró capacidades). */
  deviceTools?: ToolProvider | undefined;
  /** Lo último que se le mandó de recordatorios, para mandar solo cambios. */
  remindersKey?: string;
  /** Corta la conexión si no se autentica a tiempo. */
  authTimer?: unknown;
};

export class VoiceServer {
  private wss: WebSocketServer | null = null;
  private http: http.Server | null = null;
  private sessions = new Map<WebSocket, SocketSession>();
  private config: VoiceServerConfig;
  private readonly sttLimit: Semaphore;
  private heartbeat: unknown;
  private readonly logger: Logger;
  private readonly clock: Clock;
  private readonly fillerPhrases: FillerPhrases | undefined;

  constructor(config: VoiceServerConfig) {
    this.config = config;
    this.fillerPhrases = config.workingFiller ? new FillerPhrases(config.workingFiller.phrases) : undefined;
    this.logger = config.logger ?? createLogger({ service: 'voice' });
    this.clock = config.clock ?? systemClock;
    this.sttLimit = new Semaphore(config.maxConcurrentTranscriptions ?? VOICE_LIMITS.maxConcurrentTranscriptions);
  }

  async start(): Promise<void> {
    const allowedOrigins = this.config.allowedOrigins ?? [];
    const maxSessions = this.config.maxSessions ?? VOICE_LIMITS.maxSessions;
    const httpServer = http.createServer((req, res) => void this.handleHttp(req, res));
    this.http = httpServer;
    this.wss = new WebSocketServer({
      server: httpServer,
      maxPayload: this.config.maxMessageBytes ?? VOICE_LIMITS.maxMessageBytes,
      // Una página web ajena no puede abrir el socket: el navegador siempre manda Origin.
      verifyClient: (info: { origin?: string }, done: (ok: boolean, code?: number, message?: string) => void) => {
        if (!isOriginAllowed(info.origin || undefined, allowedOrigins)) return done(false, 401, 'Origin not allowed');
        if (this.sessions.size >= maxSessions) return done(false, 503, 'Too many connections');
        done(true);
      },
    });

    const heartbeatMs = this.config.heartbeatMs ?? VOICE_LIMITS.heartbeatMs;
    if (heartbeatMs > 0) {
      const beat = (): void => {
        this.checkAlive();
        this.heartbeat = this.clock.setTimeout(beat, heartbeatMs);
      };
      this.heartbeat = this.clock.setTimeout(beat, heartbeatMs);
    }

    this.wss.on('connection', (ws: WebSocket) => {
      this.handleConnection(ws);
    });

    this.wss.on('error', (err: Error) => {
      this.logger.error('websocket server error', { error: err });
    });

    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(this.config.port, this.config.host ?? '0.0.0.0', () => {
        httpServer.off('error', reject);
        httpServer.on('error', (err: Error) => this.logger.error('websocket server error', { error: err }));
        resolve();
      });
    }).catch((error: unknown) => {
      this.clock.clearTimeout(this.heartbeat);
      this.wss?.close();
      this.wss = null;
      this.http = null;
      throw error;
    });
  }

  /** Puerto en el que quedó escuchando (útil con port 0). */
  port(): number {
    const address = this.http?.address();
    return typeof address === 'object' && address ? address.port : this.config.port;
  }

  /** Lo que no es WebSocket: solo `POST /transcribe` si está prendido; lo demás, 426 como antes. */
  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const reply = (status: number, body: Record<string, unknown> | string) => {
      if (res.headersSent) return;
      const json = typeof body !== 'string';
      res.writeHead(status, { 'Content-Type': json ? 'application/json' : 'text/plain', Connection: 'close' });
      res.end(json ? JSON.stringify(body) : body);
    };
    const path = (req.url ?? '').split('?')[0];
    const transcribe = this.config.transcribeFile;
    if (path !== '/transcribe' || !transcribe) return reply(426, 'Upgrade Required');
    if (req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!bearer || !transcribe.authorize(bearer)) return reply(401, { error: 'unauthorized' });
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > TRANSCRIBE_MAX_BYTES) return reply(413, { error: 'too_large' });
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > TRANSCRIBE_MAX_BYTES) return reply(413, { error: 'too_large' });
        chunks.push(chunk as Buffer);
      }
    } catch {
      return reply(400, { error: 'bad_request' });
    }
    if (size === 0) return reply(400, { error: 'empty' });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TRANSCRIBE_TIMEOUT_MS);
    res.on('close', () => controller.abort());
    try {
      const text = await this.sttLimit.run(() => transcribe.run(Buffer.concat(chunks), controller.signal), controller.signal);
      reply(200, { text });
    } catch (error) {
      this.logger.warn('transcribe failed', { error: error instanceof Error ? error.message : String(error) });
      reply(controller.signal.aborted ? 504 : 500, { error: 'transcribe_failed' });
    } finally {
      clearTimeout(timer);
    }
  }

  private handleConnection(ws: WebSocket): void {
    const id = crypto.randomUUID();
    const session: DeviceSession = {
      id,
      deviceId: '',
      authenticated: false,
      client: 'device',
      protocol: 0,
      capabilities: [],
      conversationId: id,
      audioBuffer: [],
      audioFormat: null,
      sampleRate: 16000,
      connectedAt: new Date().toISOString(),
    };

    this.sessions.set(ws, {
      ws,
      session,
      state: 'idle',
      vadMode: false,
      preroll: [],
      prerollBytes: 0,
      turnSpoke: false,
      turnText: '',
      turnStartedAt: 0,
      carryText: '',
      overlaps: new Set(),
      overlapChain: Promise.resolve(),
      quietWaiters: new Set(),
      alive: true,
      authTimer: this.clock.setTimeout(() => {
        const entry = this.sessions.get(ws);
        if (entry && !entry.session.authenticated) {
          this.send(ws, { type: 'auth_error', reason: 'No se autenticó a tiempo' });
          ws.close(4008, 'auth_timeout');
        }
      }, this.config.authTimeoutMs ?? VOICE_LIMITS.authTimeoutMs),
    });

    ws.on('pong', () => {
      const entry = this.sessions.get(ws);
      if (entry) entry.alive = true;
    });

    ws.on('message', (data: RawData, isBinary: boolean) => {
      try {
        if (isBinary) {
          this.handleBinaryAudio(ws, Buffer.from(data as Buffer));
        } else {
          this.handleTextMessage(ws, data.toString());
        }
      } catch (error) {
        this.send(ws, { type: 'error', code: 'HANDLER_ERROR', message: error instanceof Error ? error.message : String(error) });
      }
    });

    ws.on('close', () => {
      this.endSession(ws);
    });

    ws.on('error', (err: Error) => {
      this.logger.warn('connection error', { error: err.message });
    });
  }

  private handleTextMessage(ws: WebSocket, data: string): void {
    const entry = this.sessions.get(ws);
    if (!entry) return;

    let msg: ClientMessage;
    try {
      msg = JSON.parse(data) as ClientMessage;
    } catch {
      this.send(ws, { type: 'error', code: 'INVALID_JSON', message: 'Mensaje no es JSON válido' });
      return;
    }

    switch (msg.type) {
      case 'auth':
        void this.handleAuth(ws, entry, msg);
        break;
      case 'wake_word_detected':
        if (!entry.session.authenticated) break;
        this.send(ws, { type: 'ready' });
        // Mientras suena algo sigue en `speaking`: lo corta el audio_start que viene después.
        if (!entry.turn) this.setState(entry, 'listening');
        break;
      case 'audio_start':
        if (!entry.session.authenticated) break;
        this.handleAudioStart(ws, entry, msg);
        break;
      case 'audio_end':
        if (!entry.session.authenticated) break;
        this.handleAudioEnd(ws, entry);
        break;
      case 'confirm':
        if (!entry.session.authenticated || entry.session.protocol < 1) break;
        if (msg.decision !== 'approve' && msg.decision !== 'reject') {
          this.send(ws, { type: 'error', code: 'INVALID_DECISION', message: 'decision debe ser approve o reject' });
          break;
        }
        this.interrupt(entry);
        void this.runTurn(entry, { confirmation: msg.decision, speechEndAt: this.clock.now() });
        break;
      case 'cancel':
        if (!entry.session.authenticated) break;
        this.interrupt(entry);
        entry.carryText = '';
        this.dropOverlaps(entry);
        this.dropUtterance(entry);
        this.setState(entry, entry.vadMode ? 'listening' : 'idle');
        break;
      case 'decide_pending':
        if (!entry.session.authenticated) break;
        void this.handleDecidePending(entry, msg);
        break;
      case 'device_result':
        if (!entry.session.authenticated) break;
        this.handleDeviceResult(entry, msg);
        break;
      case 'ping':
        this.send(ws, { type: 'pong' });
        break;
      default:
        this.send(ws, { type: 'error', code: 'UNKNOWN_MESSAGE', message: `Tipo de mensaje desconocido: ${(msg as { type?: string }).type}` });
    }
  }

  private async handleAuth(ws: WebSocket, entry: SocketSession, msg: Extract<ClientMessage, { type: 'auth' }>): Promise<void> {
    if (entry.session.authenticated || entry.authenticating) return;
    entry.authenticating = true;
    const token = typeof msg.token === 'string' ? msg.token : undefined;
    const firmware = typeof msg.firmware === 'string' ? msg.firmware : undefined;
    const dashboard = token !== undefined && this.config.verifyTicket?.(token) === true;
    let registered: { id: string } | undefined;
    if (!dashboard && token !== undefined && this.config.verifyDeviceToken) {
      registered = await this.config.verifyDeviceToken(token, firmware).catch((error: unknown) => {
        this.logger.error('device registry failed', { error });
        return undefined;
      });
    }
    entry.authenticating = false;
    if (!this.sessions.has(ws)) return;
    const device = !dashboard && (registered !== undefined || !this.config.authToken || safeTokenEqual(this.config.authToken, token));

    if (!dashboard && !device) {
      this.send(ws, { type: 'auth_error', reason: 'Token inválido' });
      ws.close(4001, 'auth_failed');
      return;
    }

    const { session } = entry;
    this.clock.clearTimeout(entry.authTimer);
    entry.authTimer = undefined;
    session.authenticated = true;
    entry.ownToken = registered !== undefined;
    session.client = dashboard ? 'dashboard' : 'device';
    session.deviceId = dashboard ? 'dashboard' : (registered?.id ?? String(msg.deviceId ?? '').slice(0, 64));
    session.protocol =
      typeof msg.protocol === 'number' && Number.isInteger(msg.protocol) && msg.protocol > 0
        ? Math.min(msg.protocol, PROTOCOL_VERSION)
        : 0;
    // Solo el dashboard (o cualquiera, si la voz corre sin auth en desarrollo) puede
    // seguir una conversación existente: un dispositivo no lee otra cambiando el id.
    if ((dashboard || !this.config.authToken) && typeof msg.conversationId === 'string' && isValidConversationId(msg.conversationId)) {
      session.conversationId = msg.conversationId;
    }
    // Del dashboard solo interesa la cámara: el volumen y lo demás son del equipo.
    const declared = session.protocol >= 1 ? parseCapabilities(msg.capabilities) : [];
    session.capabilities = dashboard ? declared.filter((c) => c === 'camera') : declared;
    entry.deviceTools = createDeviceTools(session.capabilities, (name, args, signal) => this.deviceCommand(entry, name, args, signal));

    // Antes de abrir la sesión: lo que sonó sin conexión queda entregado y el aviso normal no lo repite.
    let offlineNotice: string | null | undefined;
    const fired = session.capabilities.includes('offline_reminders') ? parseFired(msg.fired) : [];
    if (fired.length > 0 && this.config.onRemindersFired) {
      entry.authenticating = true;
      offlineNotice = await this.config.onRemindersFired(fired, session).catch((error: unknown) => {
        this.logger.error('offline reminders report failed', { error });
        return undefined;
      });
      entry.authenticating = false;
      if (!this.sessions.has(ws)) return;
    }

    this.send(
      ws,
      session.protocol >= 1
        ? { type: 'auth_ok', sessionId: session.id, protocol: session.protocol, features: PROTOCOL_FEATURES }
        : { type: 'auth_ok', sessionId: session.id },
    );
    this.setState(entry, 'idle', true);
    if (session.capabilities.includes('offline_reminders')) void this.refreshReminders([entry]);
    if (offlineNotice) void this.announceTo(entry, `offline:${session.id}`, offlineNotice);
    if (registered && session.protocol >= 1) {
      entry.registered = true;
      void this.refreshPending();
    }
  }

  /**
   * Desconecta a los dispositivos que se borraron en Ajustes: el token se revisa al
   * conectarse, y sin esto un equipo borrado seguiría conversando hasta reiniciarse.
   * Si el registro no se puede leer no se echa a nadie; se reintenta en la próxima vuelta.
   */
  async dropRevoked(): Promise<void> {
    const { isDeviceActive } = this.config;
    if (!isDeviceActive) return;
    for (const entry of [...this.sessions.values()]) {
      if (!entry.ownToken) continue;
      try {
        if (await isDeviceActive(entry.session.deviceId)) continue;
      } catch (error) {
        this.logger.error('device registry failed', { error });
        return;
      }
      this.send(entry.ws, { type: 'auth_error', reason: 'El dispositivo se borró' });
      this.endSession(entry.ws);
      entry.ws.close(4001, 'auth_failed');
    }
  }

  /** Manda una orden al equipo y espera su `device_result`. */
  private deviceCommand(
    entry: SocketSession,
    name: DeviceCommandName,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs: number = this.config.deviceCommandTimeoutMs ?? 3000,
  ): Promise<Record<string, unknown>> {
    if (!this.sessions.has(entry.ws) || entry.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('El equipo no está conectado.'));
    }
    if (signal?.aborted) return Promise.reject(new Error('Cancelado.'));
    const id = crypto.randomUUID();
    const commands = (entry.commands ??= new Map());
    return new Promise((resolve, reject) => {
      const done = (): void => {
        this.clock.clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        commands.delete(id);
      };
      const timer = this.clock.setTimeout(() => {
        done();
        reject(new Error('El equipo no respondió a tiempo.'));
      }, timeoutMs);
      const onAbort = (): void => {
        done();
        reject(new Error('Cancelado.'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      commands.set(id, {
        resolve: (result) => {
          done();
          resolve(result);
        },
        reject: (error) => {
          done();
          reject(error);
        },
      });
      this.send(entry.ws, { type: 'device_command', id, name, args });
    });
  }

  private handleDeviceResult(entry: SocketSession, msg: Extract<ClientMessage, { type: 'device_result' }>): void {
    const pending = typeof msg.id === 'string' ? entry.commands?.get(msg.id) : undefined;
    if (!pending) return; // Tarde o desconocida: ya se respondió con un error.
    if (msg.ok === true) {
      const result = msg.result && typeof msg.result === 'object' && !Array.isArray(msg.result) ? msg.result : {};
      pending.resolve(result);
    } else {
      const reason = typeof msg.error === 'string' && msg.error ? msg.error.slice(0, 200) : 'El equipo no pudo hacerlo.';
      pending.reject(new Error(reason));
    }
  }

  /**
   * Manda a los equipos que avisan sin conexión la lista de los próximos
   * recordatorios, solo si cambió desde lo último que recibieron.
   */
  async refreshReminders(only?: SocketSession[]): Promise<void> {
    const source = this.config.reminders;
    if (!source) return;
    const targets = (only ?? [...this.sessions.values()]).filter(
      (e) => e.session.authenticated && e.session.capabilities.includes('offline_reminders'),
    );
    if (targets.length === 0) return;
    let items: DeviceReminder[];
    try {
      items = toDeviceReminders(await source());
    } catch (error) {
      this.logger.error('reminders snapshot failed', { error });
      return;
    }
    const key = items.map((i) => `${i.id}|${i.text}`).join('\n');
    const nowSeconds = Math.floor((this.config.wallNow ?? Date.now)() / 1000);
    for (const entry of targets) {
      if (!this.sessions.has(entry.ws) || entry.remindersKey === key) continue;
      entry.remindersKey = key;
      this.send(entry.ws, { type: 'reminders', now: nowSeconds, items });
    }
  }

  private async handleDecidePending(entry: SocketSession, msg: Extract<ClientMessage, { type: 'decide_pending' }>): Promise<void> {
    const { ws } = entry;
    if (!entry.registered || !this.config.approvals) {
      this.send(ws, { type: 'error', code: 'NOT_ALLOWED', message: 'Solo un dispositivo con token propio puede aprobar' });
      return;
    }
    const valid =
      typeof msg.id === 'string' &&
      msg.id.length > 0 &&
      msg.id.length <= 100 &&
      (msg.decision === 'approve' || msg.decision === 'reject') &&
      typeof msg.payloadHash === 'string' &&
      msg.payloadHash.length > 0 &&
      msg.payloadHash.length <= 200;
    if (!valid) {
      this.send(ws, { type: 'error', code: 'INVALID_DECISION', message: 'decide_pending necesita id, decision y payloadHash' });
      return;
    }
    // Aprobar ejecuta: la persona tiene que haber oído justo esto, completo. Si se editó
    // después, el hash es otro y hay que decirlo de nuevo. WhatsApp solo se aprueba y sigue igual.
    const key = `${msg.id}:${msg.payloadHash}`;
    const shown = entry.pendingAction?.id === msg.id ? entry.pendingAction : undefined;
    const runs = !shown || runsOnApproval({ type: shown.type as ActionType });
    if (msg.decision === 'approve' && runs && !entry.pendingHeard?.has(key)) {
      // Al apretar, el equipo calla lo que suena y olvida la acción: se corta acá también,
      // y se manda y se dice de nuevo desde el principio.
      this.interrupt(entry);
      if (!entry.vadMode) this.setState(entry, 'idle');
      entry.pendingSpoken?.delete(key);
      delete entry.pendingKey;
      this.send(ws, { type: 'error', code: 'NOT_HEARD', message: 'Primero hay que oír la acción completa; después se aprueba' });
      await this.refreshPending();
      return;
    }
    try {
      const status = await this.config.approvals.decide(msg.id, msg.decision, msg.payloadHash, entry.session.deviceId);
      this.send(ws, { type: 'pending_result', id: msg.id, status });
    } catch (error) {
      this.send(ws, {
        type: 'error',
        code: 'PENDING_DECISION_FAILED',
        message: error instanceof Error ? error.message : String(error),
      });
      delete entry.pendingKey; // El equipo olvidó la acción al apretar: hay que mandársela otra vez.
    }
    await this.refreshPending();
  }

  /**
   * Avisa a los dispositivos registrados qué espera aprobación. La primera vez que
   * ven una acción nueva y están libres, la dicen en voz alta para que la persona
   * sepa qué aprueba antes de apretar el botón.
   */
  async refreshPending(): Promise<void> {
    const approvals = this.config.approvals;
    if (!approvals) return;
    const targets = [...this.sessions.values()].filter((e) => e.registered && e.session.authenticated);
    if (targets.length === 0) return;
    let snapshot: Awaited<ReturnType<DeviceApprovals['next']>>;
    try {
      snapshot = await approvals.next();
    } catch (error) {
      this.logger.error('approval queue failed', { error });
      return;
    }
    const key = `${snapshot.count}:${snapshot.action?.id ?? ''}:${snapshot.action?.payloadHash ?? ''}`;
    for (const entry of targets) {
      if (!this.sessions.has(entry.ws)) continue;
      if (entry.pendingKey !== key) {
        entry.pendingKey = key;
        if (snapshot.action) entry.pendingAction = snapshot.action;
        else delete entry.pendingAction;
        this.send(entry.ws, { type: 'pending', count: snapshot.count, action: snapshot.action });
      }
      const action = snapshot.action;
      entry.pendingSpoken ??= new Set();
      if (!action) continue;
      const spokenKey = `${action.id}:${action.payloadHash}`;
      if (entry.pendingSpoken.has(spokenKey) || !this.isIdleDevice(entry)) continue;
      const spoken = entry.pendingSpoken;
      const heardKeys = (entry.pendingHeard ??= new Set());
      spoken.add(spokenKey);
      void this.announceTo(
        entry,
        `pending:${action.id}`,
        approvalPrompt(action, snapshot.count),
        { onFinished: () => heardKeys.add(spokenKey) },
      ).then((heard) => {
        if (!heard) spoken.delete(spokenKey); // Se vuelve a decir en la próxima revisión.
      });
    }
  }

  /**
   * Dice en el equipo donde se aprobó cómo terminó cada acción. Si está ocupado o el
   * aviso no llegó a sonar, queda para la próxima revisión.
   */
  async refreshOutcomes(): Promise<void> {
    const approvals = this.config.approvals;
    if (!approvals?.outcomes) return;
    for (const entry of [...this.sessions.values()]) {
      if (!entry.registered || !entry.session.authenticated || !this.isIdleDevice(entry)) continue;
      const speaking = (entry.outcomesSpeaking ??= new Set());
      try {
        for (const outcome of await approvals.outcomes(entry.session.deviceId)) {
          if (speaking.has(outcome.id)) continue;
          if (!this.sessions.has(entry.ws) || !this.isIdleDevice(entry)) break;
          speaking.add(outcome.id);
          this.send(entry.ws, { type: 'pending_result', id: outcome.id, status: outcome.status });
          if (!(await this.announceTo(entry, `result:${outcome.id}`, outcome.text))) {
            speaking.delete(outcome.id); // Se vuelve a decir en la próxima revisión.
            break;
          }
          await approvals.reported?.(outcome.id);
        }
      } catch (error) {
        this.logger.error('approval outcomes failed', { error });
      }
    }
  }

  /** Nuevo audio: corta lo que esté pasando (barge-in) y valida el formato. */
  private handleAudioStart(ws: WebSocket, entry: SocketSession, msg: Extract<ClientMessage, { type: 'audio_start' }>): void {
    this.interrupt(entry);
    this.dropOverlaps(entry);
    this.dropUtterance(entry);
    entry.session.audioFormat = null;
    entry.vadMode = false;
    entry.vad = undefined;
    entry.preroll = [];
    entry.prerollBytes = 0;

    if (!(SUPPORTED_FORMATS as readonly string[]).includes(msg.format)) {
      this.send(ws, {
        type: 'error',
        code: 'UNSUPPORTED_FORMAT',
        message: `Formato de audio no soportado: ${String(msg.format)}. Usá ${SUPPORTED_FORMATS.join(', ')}.`,
      });
      this.setState(entry, 'idle');
      return;
    }
    const rate = msg.sampleRate;
    if (!Number.isInteger(rate) || rate < MIN_SAMPLE_RATE || rate > MAX_SAMPLE_RATE) {
      this.send(ws, {
        type: 'error',
        code: 'INVALID_SAMPLE_RATE',
        message: `sampleRate debe ser un entero entre ${MIN_SAMPLE_RATE} y ${MAX_SAMPLE_RATE}.`,
      });
      this.setState(entry, 'idle');
      return;
    }

    entry.session.audioFormat = msg.format;
    entry.session.sampleRate = rate;
    const { silero, vad } = this.config;
    entry.vad = silero && rate === SILERO_SAMPLE_RATE ? new SileroVad(silero, vad) : new EnergyVad({ ...vad, sampleRate: rate });
    entry.vadMode = entry.session.protocol >= 1 && msg.vad === true;
    // Sin VAD del servidor, todo lo que llega es parte de la frase.
    if (!entry.vadMode) this.startUtterance(entry, []);
    this.setState(entry, 'listening');
  }

  private handleAudioEnd(ws: WebSocket, entry: SocketSession): void {
    const { utterance } = entry;
    // En modo VAD, audio_end significa que el micrófono se apagó.
    entry.vadMode = false;
    entry.preroll = [];
    entry.prerollBytes = 0;

    if (!utterance || utterance.bytes === 0) {
      this.dropUtterance(entry);
      if (entry.session.protocol >= 1 && entry.turn) return; // El micrófono se apagó mientras el asistente responde.
      this.send(ws, { type: 'error', code: 'EMPTY_AUDIO', message: 'No hay audio para procesar' });
      if (!entry.turn) this.setState(entry, 'idle');
      return;
    }
    this.endUtterance(entry, entry.vad?.silentSincePause ?? false);
  }

  private handleBinaryAudio(ws: WebSocket, chunk: Buffer): void {
    const entry = this.sessions.get(ws);
    // Sin un audio_start válido no se acepta audio.
    if (!entry || !entry.session.authenticated || entry.session.audioFormat === null || !entry.vad) return;

    const events = entry.vad.push(chunk);
    if (entry.utterance) this.appendAudio(ws, entry, chunk);
    else if (entry.vadMode) this.pushPreroll(entry, chunk);

    for (const event of events) {
      if (event.type === 'speech_start' && entry.vadMode && !entry.utterance) {
        // La persona empezó a hablar: si el asistente estaba hablando, se calla. Recién
        // terminada una frase, lo más probable es que la siga: se corta y se suman. Pero si
        // la frase todavía se transcribe, o el asistente lleva rato pensando, el turno sigue
        // (sin hablar) hasta saber si esto dice algo o fue solo ruido.
        const continues =
          entry.turnText !== '' && this.clock.now() - entry.turnStartedAt < (this.config.continuationMs ?? CONTINUATION_MS);
        const thinking = entry.turn !== undefined && !entry.turnSpoke && !continues;
        if (!thinking) this.interrupt(entry, true);
        const preroll = entry.preroll;
        entry.preroll = [];
        entry.prerollBytes = 0;
        this.startUtterance(entry, preroll);
        if (!thinking) this.setState(entry, 'listening');
      } else if (event.type === 'pause') {
        if (entry.utterance) entry.utterance.cutAtPause = entry.utterance.transcriber.cut();
      } else if (event.type === 'speech_end' && entry.vadMode && entry.utterance) {
        this.endUtterance(entry, event.afterPause);
      }
    }

    const maxMs = this.config.maxUtteranceMs ?? 30_000;
    if (entry.vadMode && entry.utterance && this.clock.now() - entry.utterance.startedAt > maxMs) {
      this.endUtterance(entry);
    }
  }

  private appendAudio(ws: WebSocket, entry: SocketSession, chunk: Buffer): void {
    const utterance = entry.utterance;
    if (!utterance) return;
    const max = this.config.maxAudioBytes ?? 10 * 1024 * 1024;
    utterance.bytes += chunk.length;
    if (utterance.bytes > max) {
      this.send(ws, { type: 'error', code: 'AUDIO_TOO_LARGE', message: `Audio supera ${max} bytes` });
      this.dropUtterance(entry);
      // Sin VAD, el resto de esta frase se ignora hasta el próximo audio_start.
      if (!entry.vadMode) entry.session.audioFormat = null;
      return;
    }
    utterance.transcriber.append(chunk);
  }

  private pushPreroll(entry: SocketSession, chunk: Buffer): void {
    const limit = Math.round((entry.session.sampleRate * 2 * (this.config.prerollMs ?? 300)) / 1000);
    entry.preroll.push(chunk);
    entry.prerollBytes += chunk.length;
    while (entry.preroll.length > 1 && entry.prerollBytes - (entry.preroll[0]?.length ?? 0) >= limit) {
      entry.prerollBytes -= entry.preroll.shift()?.length ?? 0;
    }
  }

  private startUtterance(entry: SocketSession, preroll: Buffer[]): void {
    const controller = new AbortController();
    const { session } = entry;
    const bytesPerMs = (session.sampleRate * 2) / 1000;
    const transcriber = new ChunkedTranscriber({
      signal: controller.signal,
      minChunkBytes: Math.round((this.config.sttChunkMs ?? 2000) * bytesPerMs),
      transcribe: (pcm, signal) => this.transcribe(pcm, session, signal),
    });
    entry.utterance = { controller, transcriber, bytes: 0, startedAt: this.clock.now(), cutAtPause: false };
    for (const chunk of preroll) {
      entry.utterance.bytes += chunk.length;
      transcriber.append(chunk);
    }
  }

  private dropUtterance(entry: SocketSession): void {
    entry.utterance?.controller.abort();
    entry.utterance = undefined;
    this.notifyQuiet(entry);
  }

  private dropOverlaps(entry: SocketSession): void {
    for (const utterance of entry.overlaps) utterance.controller.abort();
    entry.overlaps.clear();
    this.notifyQuiet(entry);
  }

  /** Hay algo dicho por la persona que todavía no se sabe qué es. */
  private isHearing(entry: SocketSession): boolean {
    return entry.overlaps.size > 0 || (entry.vadMode && entry.utterance !== undefined);
  }

  private notifyQuiet(entry: SocketSession): void {
    if (this.isHearing(entry)) return;
    for (const wake of [...entry.quietWaiters]) wake();
  }

  /** Espera a que no quede nada por oír, o a que se corte el turno. */
  private whenQuiet(entry: SocketSession, signal: AbortSignal): Promise<void> {
    if (signal.aborted || !this.isHearing(entry)) return Promise.resolve();
    return new Promise((resolve) => {
      const done = (): void => {
        entry.quietWaiters.delete(done);
        signal.removeEventListener('abort', done);
        resolve();
      };
      entry.quietWaiters.add(done);
      signal.addEventListener('abort', done, { once: true });
    });
  }

  /**
   * Fin de la frase. `silentTail`: desde la última pausa solo hubo silencio; si
   * esa pausa ya mandó a transcribir lo anterior, la cola se descarta y la
   * respuesta no espera una transcripción más.
   */
  private endUtterance(entry: SocketSession, silentTail = false): void {
    const utterance = entry.utterance;
    entry.utterance = undefined;
    entry.vad?.reset();
    if (!utterance) return;
    if (silentTail && utterance.cutAtPause) utterance.transcriber.dropSegment();
    const input = { utterance, speechEndAt: this.clock.now() };
    if (entry.turn && !entry.turnSpoke) {
      entry.overlaps.add(utterance);
      entry.overlapChain = entry.overlapChain.then(() => this.resolveOverlap(entry, input));
      return;
    }
    this.notifyQuiet(entry);
    void this.runTurn(entry, input);
  }

  /**
   * Algo que se oyó mientras el asistente pensaba. Si fue ruido, el turno sigue como
   * si nada; si la persona siguió hablando, se corta y lo nuevo se suma a lo anterior.
   */
  private async resolveOverlap(entry: SocketSession, input: { utterance: Utterance; speechEndAt: number }): Promise<void> {
    const { utterance } = input;
    let empty = false;
    try {
      empty = !(await utterance.transcriber.finish()).text;
    } catch {
      // Lo informa runTurn si ya no hay turno; si lo hay, no vale cortar la respuesta por esto.
      empty = entry.turn !== undefined;
    }
    // Si la frase anterior todavía se transcribe, se la espera: cortarla sería perderla.
    if (!empty && entry.turn && !entry.turnSpoke) await entry.turnHeard;
    // Descartada mientras tanto (cancelar, otro audio_start o desconexión).
    if (!entry.overlaps.delete(utterance)) return;
    if (!empty) {
      this.interrupt(entry, true);
      void this.runTurn(entry, input);
    }
    this.notifyQuiet(entry);
  }

  private transcribe(pcm: Buffer, session: DeviceSession, signal: AbortSignal): Promise<string> {
    const processAudio = this.config.processAudio;
    if (!processAudio) return Promise.reject(new Error('El reconocimiento de voz no está configurado.'));
    return this.sttLimit.run(() => processAudio(pcm, session, { signal }), signal);
  }

  /** Corta las conexiones que no respondieron al ping anterior y vuelve a sondear las demás. */
  private checkAlive(): void {
    for (const [ws, entry] of this.sessions) {
      if (!entry.alive) {
        ws.terminate();
        this.endSession(ws);
        continue;
      }
      entry.alive = false;
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }
  }

  /**
   * Un turno: transcribir, responder (con herramientas) y hablar. En v1 el
   * texto llega en streaming y la voz empieza con la primera frase.
   */
  private async runTurn(
    entry: SocketSession,
    input: { utterance?: Utterance; confirmation?: 'approve' | 'reject'; speechEndAt: number },
  ): Promise<void> {
    const { ws, session } = entry;
    const v1 = session.protocol >= 1;

    // Puede haber otro sonando (p. ej. la respuesta a un botón apretado a mitad de la frase).
    this.interrupt(entry);
    const turn = new AbortController();
    entry.turn = turn;
    entry.turnText = '';
    entry.turnHeard = undefined;
    entry.turnStartedAt = this.clock.now();
    const { signal } = turn;
    const { utterance } = input;
    if (utterance) signal.addEventListener('abort', () => utterance.controller.abort(), { once: true });

    const t0 = input.speechEndAt;
    let firstText: number | null = null;
    let firstAudio: number | null = null;
    let sttChunks = 0;
    let speech: SpeechQueue | undefined;
    let filler: WorkingFiller | undefined;
    this.setState(entry, 'thinking');

    try {
      let text = '';
      /** Lo que dijo en esta frase, sin lo que quedó de la anterior. */
      let heard = '';
      /** Se sumó lo que quedó sin responder de la frase anterior. */
      let carried = false;
      if (utterance) {
        const transcribed = utterance.transcriber.finish();
        // `turnText` se completa antes de que siga quien espera `turnHeard`.
        entry.turnHeard = transcribed.then(
          (result) => {
            if (entry.turn !== turn) return;
            carried = Boolean(entry.carryText);
            entry.turnText = `${entry.carryText} ${result.text}`.trim();
            entry.carryText = '';
          },
          () => undefined,
        );
        const result = await transcribed;
        await entry.turnHeard;
        text = result.text;
        heard = text;
        sttChunks = result.chunks;
      }
      if (signal.aborted) return;
      const sttDone = this.clock.now();

      if (utterance) text = entry.turnText;
      else entry.carryText = '';

      if (utterance) {
        this.send(ws, { type: 'transcription', text, confidence: 0.9, ...(carried && v1 ? { continued: true as const } : {}) });
        if (!text) return; // Solo ruido: no hay nada que responder.
        // Siguió hablando mientras se transcribía: primero, saber si lo nuevo completa la frase.
        if (this.isHearing(entry)) await this.whenQuiet(entry, signal);
        if (signal.aborted) return;
      }

      // Atajo: una orden frecuente dicha con claridad se atiende sin el modelo.
      // Solo en los equipos: el chat del dashboard sigue la conversación guardada y el atajo no queda en ella.
      const quick = utterance && v1 && !input.confirmation && session.client === 'device' ? this.matchQuick(entry, heard, text) : undefined;
      if (quick?.kind === 'stop') {
        // "Para" o "cancela": lo que sonaba ya se cortó al empezar este turno; no hay nada que responder.
        this.logQuick(entry, quick);
        return;
      }
      // La cámara, solo por lo que dijo la persona. Con una confirmación abierta, lo que diga es la respuesta.
      const camera =
        utterance && !input.confirmation && !entry.confirmationOpen && session.capabilities.includes('camera') ? matchCameraIntent(text) : undefined;
      const seen = camera ? await this.useCamera(entry, camera, signal) : undefined;
      if (signal.aborted) return;
      // Una orden de cámara sin foto no pasa por el asistente: no crea ni sigue una conversación guardada.
      if (v1 && seen?.reply === undefined) this.send(ws, { type: 'conversation', id: session.conversationId });

      const quickReply = seen?.reply ?? (quick ? await this.quickReply(entry, quick, signal) : undefined);
      if (signal.aborted) return;
      if (quick && quickReply !== undefined) this.logQuick(entry, quick);

      if (quickReply === undefined && !this.config.respond) throw new Error('El asistente no está configurado.');
      speech = this.createSpeech(entry, signal, {
        // El protocolo 0 no transmite el texto: se habla la respuesta entera.
        whole: !v1,
        onAudioStart: () => {
          firstAudio = this.clock.now();
        },
      });
      const turnSpeech = speech;
      const phrases = this.fillerPhrases;
      if (turnSpeech && phrases && v1 && quickReply === undefined) {
        filler = new WorkingFiller({
          clock: this.clock,
          delayMs: this.config.workingFiller?.delayMs ?? DEFAULT_FILLER_DELAY_MS,
          started: () => signal.aborted || entry.turnSpoke || firstText !== null,
          // Solo suena: no se manda como texto ni queda en la conversación.
          say: () => turnSpeech.say(phrases.pick()),
        });
      }

      const respond = this.config.respond;
      let asksConfirmation = false;
      const response =
        quickReply ??
        (await (respond as NonNullable<typeof respond>)(text, session, {
        signal,
        ...(input.confirmation ? { confirmation: input.confirmation } : {}),
        ...(entry.deviceTools ? { tools: entry.deviceTools } : {}),
        ...(seen?.images ? { images: seen.images } : {}),
        ...(v1
          ? {
              onText: (delta: string) => {
                if (signal.aborted || !delta) return;
                filler?.cancel();
                firstText ??= this.clock.now();
                this.send(ws, { type: 'response_delta', text: delta });
                speech?.push(delta);
              },
              onEvent: (event: TurnEvent) => {
                if (signal.aborted) return;
                if (event.type === 'tool_call') filler?.toolStarted();
                if (event.type === 'confirmation_required') asksConfirmation = true;
                this.forwardEvent(ws, event);
              },
            }
          : {}),
        }));
      // Cada respuesta del modelo resuelve o descarta la confirmación anterior; si falla, sigue como estaba.
      if (quickReply === undefined) entry.confirmationOpen = asksConfirmation;
      filler?.cancel();
      if (signal.aborted) return;
      // Ya tiene respuesta: lo que diga ahora es otra frase, no la continuación de esta.
      entry.turnText = '';
      firstText ??= this.clock.now();
      this.send(ws, { type: 'response_text', text: response });

      if (speech) {
        await speech.finish(response);
        if (signal.aborted) return;
      }

      const metrics: TurnMetrics = {
        sttMs: Math.round(sttDone - t0),
        firstTextMs: Math.round(firstText - t0),
        firstAudioMs: firstAudio === null ? null : Math.round(firstAudio - t0),
        totalMs: Math.round(this.clock.now() - t0 - (speech?.pausedMs ?? 0)),
        sttChunks,
      };
      if (v1) this.send(ws, { type: 'metrics', ...metrics });
      this.config.onMetrics?.(metrics, session);
    } catch (error) {
      if (signal.aborted) return;
      this.send(ws, {
        type: 'error',
        code: 'PROCESSING_ERROR',
        message: error instanceof Error ? error.message : String(error),
      });
      await speech?.abandon();
    } finally {
      filler?.cancel();
      await speech?.played();
      if (entry.turn === turn) {
        entry.turn = undefined;
        entry.turnSpoke = false;
        this.setState(entry, entry.vadMode ? 'listening' : 'idle');
      }
    }
  }

  /**
   * La orden de atajo de la frase, si el atajo está prendido. "Para" se busca
   * solo en lo que se dijo ahora: si quedó una frase anterior sin responder, igual la cancela.
   * Con una confirmación abierta no hay atajo: "cancela" tiene que rechazarla, no dejarla
   * esperando un "sí" que se diga después por otra cosa.
   */
  private matchQuick(entry: SocketSession, heard: string, text: string): QuickIntent | undefined {
    if (!this.config.quickIntents || entry.confirmationOpen) return undefined;
    if (matchQuickIntent(heard)?.kind === 'stop') return { kind: 'stop' };
    return matchQuickIntent(text);
  }

  /**
   * Cumple un pedido de cámara. Con la foto, sigue el asistente; encender o
   * apagar el saludo, o que la cámara falle, se contesta aquí mismo.
   */
  private async useCamera(entry: SocketSession, intent: CameraIntent, signal: AbortSignal): Promise<{ images?: ChatImage[]; reply?: string }> {
    this.logger.info('turn camera intent', { intent, client: entry.session.client, deviceId: entry.session.deviceId });
    try {
      if (intent === 'look') {
        const { photo } = await this.deviceCommand(entry, 'take_photo', {}, signal, CAMERA_TIMEOUT_MS);
        if (!isJpegBase64(photo, MAX_VOICE_PHOTO_BYTES)) throw new Error('La foto no llegó bien.');
        return { images: [{ mime: 'image/jpeg', data: photo }] };
      }
      const on = intent === 'greeting_on';
      await this.deviceCommand(entry, 'set_face_greeting', { on }, signal);
      return {
        reply: on
          ? 'Listo, te voy a saludar cuando te vea. La cámara queda encendida mientras el panel esté a la vista.'
          : 'Listo, apagué la cámara y ya no te voy a saludar.',
      };
    } catch (error) {
      return { reply: `No pude usar la cámara. ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  /** Queda en el registro como un turno más, marcado como atajo (sin el texto de la persona). */
  private logQuick(entry: SocketSession, intent: QuickIntent): void {
    this.logger.info('turn quick intent', { intent: intent.kind, client: entry.session.client, deviceId: entry.session.deviceId });
  }

  /**
   * La respuesta del atajo, o undefined para que responda el modelo (no hay
   * equipo con volumen, o no se pudo leer el volumen actual). El volumen va
   * por la misma herramienta del equipo que usa el modelo, con sus límites.
   */
  private async quickReply(entry: SocketSession, intent: QuickIntent, signal: AbortSignal): Promise<string | undefined> {
    const timeZone = this.config.quickIntents?.timeZone;
    const now = new Date((this.config.wallNow ?? Date.now)());
    switch (intent.kind) {
      case 'time':
        return timeZone ? sayTime(now, timeZone) : undefined;
      case 'date':
        return timeZone ? sayDate(now, timeZone) : undefined;
      case 'volume_set':
      case 'volume_step': {
        const tools = entry.deviceTools;
        if (!tools) return undefined;
        try {
          if (!(await tools.listTools()).some((t) => t.name === 'device_set_volume')) return undefined;
        } catch {
          return undefined;
        }
        let level: number;
        if (intent.kind === 'volume_set') {
          level = intent.level;
        } else {
          const current = await tools
            .callTool('device_status', {}, { signal })
            .then((raw) => (JSON.parse(raw) as { volume?: unknown }).volume)
            .catch(() => undefined);
          if (typeof current !== 'number' || !Number.isFinite(current)) return undefined;
          level = Math.max(0, Math.min(100, Math.round(current + intent.delta)));
        }
        try {
          const raw = await tools.callTool('device_set_volume', { level }, { signal });
          const applied = (JSON.parse(raw) as { volume?: unknown }).volume;
          return sayVolume(typeof applied === 'number' && Number.isFinite(applied) ? applied : level);
        } catch (error) {
          if (signal.aborted) return undefined;
          return `No pude cambiar el volumen: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      default:
        return undefined;
    }
  }

  private forwardEvent(ws: WebSocket, event: TurnEvent): void {
    switch (event.type) {
      case 'tool_call':
        this.send(ws, { type: 'tool', id: event.id, name: event.tool, status: 'running' });
        break;
      case 'tool_result':
        this.send(ws, { type: 'tool', id: event.id, name: event.tool, status: 'ok' });
        break;
      case 'tool_error':
        this.send(ws, { type: 'tool', id: event.id, name: event.tool, status: 'error' });
        break;
      case 'confirmation_required':
        this.send(ws, { type: 'confirmation_required', tool: event.tool, args: event.args });
        break;
      default:
        break;
    }
  }

  /**
   * Voz de un turno o de un aviso, al ritmo en que suena. `whole`: el texto ya
   * está completo. Devuelve undefined si no hay síntesis configurada.
   */
  private createSpeech(
    entry: SocketSession,
    signal: AbortSignal,
    options: { whole: boolean; onAudioStart?: () => void; onError?: () => void },
  ): SpeechQueue | undefined {
    const { ws, session } = entry;
    const speak = this.config.speak;
    if (!speak) return undefined;
    return new SpeechQueue({
      speak: async (text, speakOptions) => {
        // No hablarle encima a la persona: primero, saber qué dijo.
        if (!entry.turnSpoke && this.isHearing(entry)) await this.whenQuiet(entry, signal);
        if (signal.aborted) return;
        // Empezó a hablar mientras se sintetizaba la primera frase: el audio espera también.
        const held: Parameters<SpeakOptions['onChunk']>[0][] = [];
        await speak(text, session, {
          signal: speakOptions.signal,
          onChunk: (chunk) => {
            if (!entry.turnSpoke && (held.length > 0 || this.isHearing(entry))) held.push(chunk);
            else speakOptions.onChunk(chunk);
          },
        });
        if (held.length === 0) return;
        await this.whenQuiet(entry, signal);
        if (!signal.aborted) held.forEach(speakOptions.onChunk);
      },
      signal,
      split: options.whole ? WHOLE_TEXT_SPLIT : undefined,
      leadMs: this.config.playbackLeadMs,
      clock: this.clock,
      onAudioStart: (sampleRate) => {
        options.onAudioStart?.();
        entry.turnSpoke = true;
        this.send(ws, { type: 'audio_start', sampleRate, format: 'pcm16' });
        this.setState(entry, 'speaking');
      },
      onChunk: (pcm) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(pcm);
      },
      onAudioEnd: () => this.send(ws, { type: 'audio_end' }),
      onError: (error) => {
        options.onError?.();
        this.send(ws, { type: 'error', code: 'TTS_ERROR', message: error.message });
      },
    });
  }

  /**
   * La persona interrumpe: se corta el turno. Con `carry` (la persona siguió
   * hablando, detectado por el VAD) y si el asistente todavía no había
   * hablado, lo que dijo se suma a la próxima frase en vez de perderse.
   */
  private interrupt(entry: SocketSession, carry = false): void {
    if (!entry.turn) return;
    if (carry && !entry.turnSpoke && entry.turnText) entry.carryText = entry.turnText;
    const spoke = entry.turnSpoke;
    this.cancelTurn(entry);
    if (spoke && entry.session.protocol >= 1) this.send(entry.ws, { type: 'audio_stop' });
  }

  private cancelTurn(entry: SocketSession): void {
    entry.turn?.abort();
    entry.turn = undefined;
    entry.turnSpoke = false;
  }

  private setState(entry: SocketSession, state: VoiceState, force = false): void {
    if (entry.session.protocol < 1 || (entry.state === state && !force)) return;
    entry.state = state;
    this.send(entry.ws, { type: 'state', state });
  }

  private endSession(ws: WebSocket): void {
    const entry = this.sessions.get(ws);
    if (!entry) return;
    this.clock.clearTimeout(entry.authTimer);
    this.cancelTurn(entry);
    this.dropOverlaps(entry);
    this.dropUtterance(entry);
    this.sessions.delete(ws);
    for (const pending of [...(entry.commands?.values() ?? [])]) pending.reject(new Error('El equipo se desconectó.'));
    try {
      this.config.onSessionEnd?.(entry.session);
    } catch (error) {
      this.logger.error('session end hook failed', { error });
    }
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  private isIdleDevice(entry: SocketSession): boolean {
    return (
      entry.session.authenticated &&
      entry.session.client === 'device' &&
      entry.session.protocol >= 1 &&
      !entry.turn &&
      !entry.utterance &&
      entry.overlaps.size === 0
    );
  }

  /** Dispositivos (no el dashboard, que tiene sus propios avisos) que pueden decir algo ya. */
  private idleDevices(): SocketSession[] {
    return [...this.sessions.values()].filter((entry) => this.isIdleDevice(entry));
  }

  /** Hay al menos un dispositivo conectado y libre para decir un aviso. */
  canAnnounce(): boolean {
    return this.idleDevices().length > 0;
  }

  /**
   * Dice un aviso (un recordatorio vencido) en los dispositivos libres. Si la
   * persona habla encima, se corta como cualquier respuesta. Termina cuando el
   * aviso dejó de sonar, así dos seguidos no se pisan. Devuelve en cuántos
   * dispositivos empezó a sonar.
   */
  async announce(id: string, text: string, reminderId?: string): Promise<number> {
    const targets = this.idleDevices();
    const heard = await Promise.all(targets.map((entry) => this.announceTo(entry, id, text, { reminderId })));
    return heard.filter(Boolean).length;
  }

  /** Devuelve false si se cortó o falló antes de que sonara algo. `onFinished`: sonó completo.
   * `reminderId` le dice al equipo cuál de los recordatorios que guarda ya se dijo. */
  private async announceTo(entry: SocketSession, id: string, text: string, options: { reminderId?: string | undefined; onFinished?: () => void } = {}): Promise<boolean> {
    this.interrupt(entry);
    const turn = new AbortController();
    entry.turn = turn;
    entry.turnSpoke = false;
    entry.turnText = '';
    this.send(entry.ws, { type: 'announce', id, text, ...(options.reminderId ? { reminderId: options.reminderId } : {}) });
    this.setState(entry, 'speaking');
    try {
      let started = false;
      let failed = false;
      const speech = this.createSpeech(entry, turn.signal, {
        whole: true,
        onAudioStart: () => (started = true),
        onError: () => (failed = true),
      });
      await speech?.finish(text);
      await speech?.played();
      if (!failed && !turn.signal.aborted) options.onFinished?.();
      return started || !(failed || turn.signal.aborted);
    } finally {
      if (entry.turn === turn) {
        entry.turn = undefined;
        entry.turnSpoke = false;
        this.setState(entry, entry.vadMode ? 'listening' : 'idle');
      }
    }
  }

  broadcast(message: ServerMessage): void {
    for (const [ws] of this.sessions) {
      this.send(ws, message);
    }
  }

  getSession(ws: WebSocket): DeviceSession | undefined {
    return this.sessions.get(ws)?.session;
  }

  connectionCount(): number {
    return this.sessions.size;
  }

  async stop(): Promise<void> {
    if (!this.wss) return;
    this.clock.clearTimeout(this.heartbeat);
    this.heartbeat = undefined;
    for (const ws of [...this.sessions.keys()]) {
      this.endSession(ws);
      ws.close(1001, 'server_shutdown');
    }

    await new Promise<void>((resolve) => {
      this.wss?.close(() => resolve());
    });
    this.wss = null;
    await new Promise<void>((resolve) => {
      if (!this.http) return resolve();
      this.http.closeAllConnections?.();
      this.http.close(() => resolve());
    });
    this.http = null;
  }
}

/** Nota de voz más grande que esto no se transcribe (unos 2 minutos de Opus). */
export const TRANSCRIBE_MAX_BYTES = 2 * 1024 * 1024;
const TRANSCRIBE_TIMEOUT_MS = 120_000;

function parseCapabilities(value: unknown): DeviceCapability[] {
  if (!Array.isArray(value)) return [];
  const known = new Set<string>(DEVICE_CAPABILITIES);
  return [...new Set(value.filter((c): c is DeviceCapability => typeof c === 'string' && known.has(c)))];
}

/** `<recordatorio>@<hora ISO>`, como los mandó el servidor; lo que no encaja se ignora. */
function parseFired(value: unknown): FiredReminder[] {
  if (!Array.isArray(value)) return [];
  const fired: FiredReminder[] = [];
  for (const raw of value.slice(0, MAX_DEVICE_REMINDERS)) {
    if (typeof raw !== 'string' || raw.length > 120) continue;
    const at = raw.lastIndexOf('@');
    const reminderId = raw.slice(0, at);
    const when = raw.slice(at + 1);
    if (at <= 0 || !/^[\w-]+$/.test(reminderId) || !Number.isFinite(Date.parse(when))) continue;
    fired.push({ reminderId, at: new Date(when).toISOString() });
  }
  return fired;
}

function toDeviceReminders(items: UpcomingReminderInput[]): DeviceReminder[] {
  const out: DeviceReminder[] = [];
  for (const item of items) {
    const at = Math.floor(Date.parse(item.at) / 1000);
    if (!Number.isFinite(at) || item.id.length > 100) continue;
    const chars = [...item.text.replace(/\s+/g, ' ').trim()];
    const text = chars.length > MAX_REMINDER_TEXT ? `${chars.slice(0, MAX_REMINDER_TEXT - 1).join('')}…` : chars.join('');
    out.push({ id: item.id, at, text });
    if (out.length >= MAX_DEVICE_REMINDERS) break;
  }
  return out;
}

export function createVoiceServer(config: VoiceServerConfig): VoiceServer {
  return new VoiceServer(config);
}
