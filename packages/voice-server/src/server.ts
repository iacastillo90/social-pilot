import { WebSocketServer, WebSocket } from 'ws';
import type { RawData } from 'ws';
import type { IncomingMessage } from 'http';
import type { ClientMessage, DeviceSession, ServerMessage } from './protocol.js';

export interface VoiceServerConfig {
  port: number;
  host?: string;
  /** Token compartido que el dispositivo envía en el mensaje `auth`. */
  authToken?: string;
  /** Máximo de bytes acumulados por sesión (default 10 MB ≈ 5 min de PCM16 16 kHz). */
  maxAudioBytes?: number;
  /** Callback opcional para procesar el audio transcribido (inyección para tests). */
  processAudio?: (audio: Buffer, session: DeviceSession) => Promise<string>;
  /** Callback opcional para la respuesta final en texto (inyección para tests). */
  respond?: (text: string, session: DeviceSession) => Promise<string>;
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
  /** Cambia con cada `audio_start`; los turnos viejos se descartan. */
  turnId: number;
  audioBytes: number;
  speech?: AbortController | undefined;
};

export class VoiceServer {
  private wss: WebSocketServer | null = null;
  private sessions = new Map<WebSocket, SocketSession>();
  private config: VoiceServerConfig;

  constructor(config: VoiceServerConfig) {
    this.config = config;
  }

  async start(): Promise<void> {
    this.wss = new WebSocketServer({
      port: this.config.port,
      host: this.config.host ?? '0.0.0.0',
    });

    this.wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      this.handleConnection(ws, req);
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

  private handleConnection(ws: WebSocket, _req: IncomingMessage): void {
    const session: DeviceSession = {
      id: crypto.randomUUID(),
      deviceId: '',
      authenticated: false,
      audioBuffer: [],
      audioFormat: null,
      sampleRate: 16000,
      connectedAt: new Date().toISOString(),
    };

    this.sessions.set(ws, { ws, session, turnId: 0, audioBytes: 0 });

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
      this.sessions.delete(ws);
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
        entry.turnId += 1;
        entry.speech?.abort();
        entry.speech = undefined;
        entry.audioBytes = 0;
        entry.session.audioBuffer = [];
        entry.session.audioFormat = msg.format;
        entry.session.sampleRate = msg.sampleRate;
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

    if (this.config.authToken && token !== this.config.authToken) {
      this.send(ws, { type: 'auth_error', reason: 'Token inválido' });
      ws.close(4001, 'auth_failed');
      return;
    }

    entry.session.authenticated = true;
    entry.session.deviceId = deviceId;
    this.send(ws, { type: 'auth_ok', sessionId: entry.session.id });
  }

  private handleBinaryAudio(ws: WebSocket, chunk: Buffer): void {
    const entry = this.sessions.get(ws);
    if (!entry || !entry.session.authenticated) return;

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
    const turnId = entry.turnId;
    const audio = Buffer.concat(session.audioBuffer);
    session.audioBuffer = [];

    if (audio.length === 0) {
      this.send(ws, { type: 'error', code: 'EMPTY_AUDIO', message: 'No hay audio para procesar' });
      return;
    }

    try {
      const text = this.config.processAudio
        ? await this.config.processAudio(audio, session)
        : `Transcripción simulada (${audio.length} bytes, ${session.audioFormat ?? 'pcm16'} @ ${session.sampleRate}Hz)`;

      if (entry.turnId !== turnId) return;
      this.send(ws, { type: 'transcription', text, confidence: 0.9 });

      const response = this.config.respond
        ? await this.respond(text, session)
        : `Procesé tu mensaje: "${text}"`;

      if (entry.turnId !== turnId) return;
      this.send(ws, { type: 'response_text', text: response });

      if (!this.config.speak) return;

      const controller = new AbortController();
      entry.speech = controller;
      let audioStarted = false;

      const onChunk = ({ pcm, sampleRate }: { pcm: Buffer; sampleRate: number }): void => {
        if (entry.turnId !== turnId || controller.signal.aborted) return;
        if (!audioStarted) {
          this.send(ws, { type: 'audio_start', sampleRate, format: 'pcm16' });
          audioStarted = true;
        }
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(pcm);
        }
      };

      try {
        await this.config.speak(response, session, { signal: controller.signal, onChunk });
      } catch (error) {
        if (!controller.signal.aborted && entry.turnId === turnId) {
          this.send(ws, {
            type: 'error',
            code: 'TTS_ERROR',
            message: error instanceof Error ? error.message : String(error),
          });
        }
      } finally {
        if (entry.speech === controller) entry.speech = undefined;
        if (audioStarted && !controller.signal.aborted && entry.turnId === turnId) {
          this.send(ws, { type: 'audio_end' });
        }
      }
    } catch (error) {
      if (entry.turnId !== turnId) return;
      this.send(ws, {
        type: 'error',
        code: 'PROCESSING_ERROR',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async respond(text: string, session: DeviceSession): Promise<string> {
    if (this.config.respond) return this.config.respond(text, session);
    return `Procesé tu mensaje: "${text}"`;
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
    for (const [ws, entry] of this.sessions) {
      entry.speech?.abort();
      ws.close(1001, 'server_shutdown');
    }
    this.sessions.clear();

    await new Promise<void>((resolve) => {
      this.wss?.close(() => resolve());
    });
    this.wss = null;
  }
}

export function createVoiceServer(config: VoiceServerConfig): VoiceServer {
  return new VoiceServer(config);
}