import { WebSocketServer, WebSocket } from 'ws';
import type { RawData } from 'ws';
import { isOriginAllowed, safeTokenEqual } from '@social-pilot/core';
import type { ClientMessage, DeviceSession, ServerMessage } from './protocol.js';

/** Formatos de audio que el servidor sabe decodificar hoy. */
const SUPPORTED_FORMATS = ['pcm16'] as const;
const MIN_SAMPLE_RATE = 8000;
const MAX_SAMPLE_RATE = 48000;

/** Opciones de un turno: `signal` se aborta si el dispositivo vuelve a hablar o se desconecta. */
export type TurnOptions = { signal: AbortSignal };

export interface VoiceServerConfig {
  port: number;
  host?: string;
  /** Token compartido que el dispositivo envía en el mensaje `auth`. Sin token, no se valida (solo desarrollo). */
  authToken?: string | undefined;
  /**
   * Orígenes de navegador aceptados. El ESP32 no manda Origin y siempre entra;
   * una página web siempre lo manda, así que con la lista vacía ninguna entra.
   */
  allowedOrigins?: readonly string[];
  /** Máximo de bytes acumulados por sesión (default 10 MB ≈ 5 min de PCM16 16 kHz). */
  maxAudioBytes?: number;
  /** Transcribe el audio del turno. */
  processAudio?: (audio: Buffer, session: DeviceSession, options: TurnOptions) => Promise<string>;
  /** Respuesta final en texto (LLM + herramientas); debe respetar `signal`. */
  respond?: (text: string, session: DeviceSession, options: TurnOptions) => Promise<string>;
  /** Se llama al cerrar la conexión, para liberar el estado de la sesión (p. ej. su historial). */
  onSessionEnd?: (session: DeviceSession) => void;
  /** Sintetiza la respuesta y transmite PCM 16-bit; `signal` cancela por barge-in. */
  speak?: (
    text: string,
    session: DeviceSession,
    options: {
      signal: AbortSignal;
      onChunk: (chunk: { pcm: Buffer; sampleRate: number }) => void;
    },
  ) => Promise<void>;
}

type SocketSession = {
  ws: WebSocket;
  session: DeviceSession;
  audioBytes: number;
  /** Cancela el turno en curso: STT, LLM, herramientas y síntesis. */
  turn?: AbortController | undefined;
};

export class VoiceServer {
  private wss: WebSocketServer | null = null;
  private sessions = new Map<WebSocket, SocketSession>();
  private config: VoiceServerConfig;

  constructor(config: VoiceServerConfig) {
    this.config = config;
  }

  async start(): Promise<void> {
    const allowedOrigins = this.config.allowedOrigins ?? [];
    this.wss = new WebSocketServer({
      port: this.config.port,
      host: this.config.host ?? '0.0.0.0',
      // Una página web ajena no puede abrir el socket: el navegador siempre manda Origin.
      verifyClient: (info: { origin?: string }) => isOriginAllowed(info.origin || undefined, allowedOrigins),
    });

    this.wss.on('connection', (ws: WebSocket) => {
      this.handleConnection(ws);
    });

    this.wss.on('error', (err: Error) => {
      console.error('[VoiceServer] WebSocket error:', err.message);
    });

    await new Promise<void>((resolve) => {
      if (this.wss) {
        this.wss.on('listening', () => resolve());
      }
    });
  }

  private handleConnection(ws: WebSocket): void {
    const session: DeviceSession = {
      id: crypto.randomUUID(),
      deviceId: '',
      authenticated: false,
      audioBuffer: [],
      audioFormat: null,
      sampleRate: 16000,
      connectedAt: new Date().toISOString(),
    };

    this.sessions.set(ws, { ws, session, audioBytes: 0 });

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
      console.error('[VoiceServer] Connection error:', err.message);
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
        this.handleAuth(ws, msg.token, msg.deviceId);
        break;
      case 'wake_word_detected':
        if (!entry.session.authenticated) break;
        this.send(ws, { type: 'ready' });
        break;
      case 'audio_start':
        if (!entry.session.authenticated) break;
        this.handleAudioStart(ws, entry, msg);
        break;
      case 'audio_end':
        if (!entry.session.authenticated) break;
        void this.handleAudioEnd(ws, entry);
        break;
      case 'ping':
        this.send(ws, { type: 'pong' });
        break;
      default:
        this.send(ws, { type: 'error', code: 'UNKNOWN_MESSAGE', message: `Tipo de mensaje desconocido: ${(msg as { type?: string }).type}` });
    }
  }

  private handleAuth(ws: WebSocket, token: string, deviceId: string): void {
    const entry = this.sessions.get(ws);
    if (!entry) return;

    if (this.config.authToken && !safeTokenEqual(this.config.authToken, typeof token === 'string' ? token : undefined)) {
      this.send(ws, { type: 'auth_error', reason: 'Token inválido' });
      ws.close(4001, 'auth_failed');
      return;
    }

    entry.session.authenticated = true;
    entry.session.deviceId = deviceId;
    this.send(ws, { type: 'auth_ok', sessionId: entry.session.id });
  }

  /** Nuevo turno: corta el anterior (barge-in) y valida el formato antes de aceptar audio. */
  private handleAudioStart(
    ws: WebSocket,
    entry: SocketSession,
    msg: Extract<ClientMessage, { type: 'audio_start' }>,
  ): void {
    this.cancelTurn(entry);
    entry.audioBytes = 0;
    entry.session.audioBuffer = [];
    entry.session.audioFormat = null;

    if (!(SUPPORTED_FORMATS as readonly string[]).includes(msg.format)) {
      this.send(ws, {
        type: 'error',
        code: 'UNSUPPORTED_FORMAT',
        message: `Formato de audio no soportado: ${String(msg.format)}. Usá ${SUPPORTED_FORMATS.join(', ')}.`,
      });
      return;
    }
    const rate = msg.sampleRate;
    if (!Number.isInteger(rate) || rate < MIN_SAMPLE_RATE || rate > MAX_SAMPLE_RATE) {
      this.send(ws, {
        type: 'error',
        code: 'INVALID_SAMPLE_RATE',
        message: `sampleRate debe ser un entero entre ${MIN_SAMPLE_RATE} y ${MAX_SAMPLE_RATE}.`,
      });
      return;
    }

    entry.session.audioFormat = msg.format;
    entry.session.sampleRate = rate;
  }

  private cancelTurn(entry: SocketSession): void {
    entry.turn?.abort();
    entry.turn = undefined;
  }

  private endSession(ws: WebSocket): void {
    const entry = this.sessions.get(ws);
    if (!entry) return;
    this.cancelTurn(entry);
    this.sessions.delete(ws);
    try {
      this.config.onSessionEnd?.(entry.session);
    } catch (error) {
      console.error('[VoiceServer] onSessionEnd error:', error instanceof Error ? error.message : error);
    }
  }

  private handleBinaryAudio(ws: WebSocket, chunk: Buffer): void {
    const entry = this.sessions.get(ws);
    // Sin un audio_start válido no se acepta audio.
    if (!entry || !entry.session.authenticated || entry.session.audioFormat === null) return;

    const max = this.config.maxAudioBytes ?? 10 * 1024 * 1024;
    entry.audioBytes += chunk.length;
    if (entry.audioBytes > max) {
      this.send(ws, { type: 'error', code: 'AUDIO_TOO_LARGE', message: `Audio supera ${max} bytes` });
      entry.session.audioBuffer = [];
      return;
    }

    entry.session.audioBuffer.push(chunk);
  }

  private async handleAudioEnd(ws: WebSocket, entry: SocketSession): Promise<void> {
    const { session } = entry;
    const audio = Buffer.concat(session.audioBuffer);
    session.audioBuffer = [];

    if (audio.length === 0) {
      this.send(ws, { type: 'error', code: 'EMPTY_AUDIO', message: 'No hay audio para procesar' });
      return;
    }

    // Un turno por vez: todo lo que sigue se cancela con esta señal.
    this.cancelTurn(entry);
    const turn = new AbortController();
    entry.turn = turn;
    const { signal } = turn;
    const options: TurnOptions = { signal };

    try {
      const text = this.config.processAudio
        ? await this.config.processAudio(audio, session, options)
        : `Transcripción simulada (${audio.length} bytes, ${session.audioFormat ?? 'pcm16'} @ ${session.sampleRate}Hz)`;
      if (signal.aborted) return;
      this.send(ws, { type: 'transcription', text, confidence: 0.9 });

      const response = this.config.respond
        ? await this.config.respond(text, session, options)
        : `Procesé tu mensaje: "${text}"`;
      if (signal.aborted) return;
      this.send(ws, { type: 'response_text', text: response });

      if (this.config.speak) await this.streamSpeech(ws, response, session, signal);
    } catch (error) {
      if (signal.aborted) return;
      this.send(ws, {
        type: 'error',
        code: 'PROCESSING_ERROR',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (entry.turn === turn) entry.turn = undefined;
    }
  }

  /** Transmite la síntesis como `audio_start` → binario → `audio_end`, salvo que el turno se cancele. */
  private async streamSpeech(ws: WebSocket, text: string, session: DeviceSession, signal: AbortSignal): Promise<void> {
    const speak = this.config.speak;
    if (!speak) return;
    let audioStarted = false;

    const onChunk = ({ pcm, sampleRate }: { pcm: Buffer; sampleRate: number }): void => {
      if (signal.aborted) return;
      if (!audioStarted) {
        this.send(ws, { type: 'audio_start', sampleRate, format: 'pcm16' });
        audioStarted = true;
      }
      if (ws.readyState === WebSocket.OPEN) ws.send(pcm);
    };

    try {
      await speak(text, session, { signal, onChunk });
    } catch (error) {
      if (!signal.aborted) {
        this.send(ws, { type: 'error', code: 'TTS_ERROR', message: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      if (audioStarted && !signal.aborted) this.send(ws, { type: 'audio_end' });
    }
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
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
    for (const ws of [...this.sessions.keys()]) {
      this.endSession(ws);
      ws.close(1001, 'server_shutdown');
    }

    await new Promise<void>((resolve) => {
      this.wss?.close(() => resolve());
    });
    this.wss = null;
  }
}

export function createVoiceServer(config: VoiceServerConfig): VoiceServer {
  return new VoiceServer(config);
}