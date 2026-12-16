import {
  Assistant,
  ConversationRepository,
  MCPClient,
  createLlmClient,
  createMCPClient,
  type LlmClient,
  type TurnEvent,
} from '@social-pilot/assistant';
import { createCredentialsStore, createPlanner, loadConfig as loadCoreConfig, type CredentialsStore, type Planner } from '@social-pilot/core';

import { loadVoiceConfig } from './config.js';
import { WhisperCppSTT, createWhisperCppSTT } from './stt/whisper-cpp.js';
import { PiperTTS, createPiperTTS, type PiperSpeakOptions } from './tts/piper.js';
import type { EventCallback, STTResult, TTSResult, VoiceBackendConfig, VoiceBackendEvent } from './types.js';

export type RespondOptions = {
  /** Una conversación por conexión o dispositivo: los historiales nunca se mezclan. */
  conversationId: string;
  /** Cancela el LLM y las herramientas en curso (barge-in o desconexión). */
  signal?: AbortSignal | undefined;
  /** Recibe el texto a medida que el modelo lo escribe. */
  onText?: ((delta: string) => void) | undefined;
  /** Herramientas y permisos del turno. */
  onEvent?: ((event: TurnEvent) => void) | undefined;
  /** Respuesta explícita (botón) a la acción que pidió permiso. */
  confirmation?: 'approve' | 'reject' | undefined;
};

export type VoiceBackendDeps = {
  credentials?: CredentialsStore;
  llm?: LlmClient;
  repository?: ConversationRepository;
  storageDir?: string;
  timeZone?: string;
  /** Memoria y política de Ajustes; por defecto, las del almacén compartido. */
  planner?: Planner;
};

/**
 * Voz del asistente: whisper.cpp para transcribir, el núcleo de
 * `@social-pilot/assistant` (LLM + herramientas MCP + conversaciones guardadas)
 * para responder y Piper para hablar.
 */
export class VoiceBackend {
  private readonly config: VoiceBackendConfig;
  private readonly deps: VoiceBackendDeps;
  private stt: WhisperCppSTT | null = null;
  private tts: PiperTTS | null = null;
  private mcp: MCPClient | null = null;
  private assistant: Assistant | null = null;
  private eventCallbacks: EventCallback[] = [];

  constructor(config?: Partial<VoiceBackendConfig>, deps: VoiceBackendDeps = {}) {
    this.config = loadVoiceConfig(config);
    this.deps = deps;
  }

  onEvent(callback: EventCallback): () => void {
    this.eventCallbacks.push(callback);
    return () => {
      const idx = this.eventCallbacks.indexOf(callback);
      if (idx >= 0) this.eventCallbacks.splice(idx, 1);
    };
  }

  private emit(event: VoiceBackendEvent): void {
    for (const cb of this.eventCallbacks) {
      try {
        cb(event);
      } catch (err) {
        console.error('[VoiceBackend] Event callback error:', err);
      }
    }
  }

  private log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void {
    const levels = { debug: 0, info: 1, warn: 2, error: 3 };
    if (levels[level] >= levels[this.config.logLevel ?? 'info']) {
      console[level === 'debug' ? 'log' : level](`[VoiceBackend] ${message}`);
    }
  }

  async initialize(): Promise<void> {
    this.log('info', 'Inicializando Voice Backend...');
    const core = loadCoreConfig();

    const mcp = createMCPClient({
      config: { ...this.config.mcp, clientName: 'social-pilot-voice' },
      onError: (err) => this.emit({ type: 'error', message: `MCP: ${err.message}` }),
      onToolList: (tools) => this.log('info', `Herramientas MCP: ${tools.map((t) => t.name).join(', ')}`),
    });
    await mcp.connect();
    this.mcp = mcp;

    this.stt = createWhisperCppSTT({
      config: this.config.stt,
      onError: (err) => this.emit({ type: 'error', message: `STT: ${err.message}` }),
    });
    this.tts = createPiperTTS({
      config: this.config.tts,
      onError: (err) => this.emit({ type: 'error', message: `TTS: ${err.message}` }),
    });

    // El LLM se lee de Ajustes > Asistente en cada turno: misma fuente que el dashboard.
    const credentials = this.deps.credentials ?? createCredentialsStore();
    const storageDir = this.deps.storageDir ?? core.storageDir;
    const timeZone = this.deps.timeZone ?? core.timezone;
    this.assistant = new Assistant({
      llm: this.deps.llm ?? createLlmClient({ credentials }),
      tools: mcp,
      repository: this.deps.repository ?? new ConversationRepository({ storageDir }),
      planner: this.deps.planner ?? createPlanner({ storageDir, timeZone }),
      timeZone,
    });

    this.log('info', 'Voice Backend inicializado correctamente');
  }

  /** Transcribe PCM 16-bit mono que llega por WebSocket. */
  async transcribeAudio(pcm: Buffer, sampleRate?: number, signal?: AbortSignal): Promise<STTResult> {
    if (!this.stt) throw new Error('El backend de voz no está inicializado.');
    const result = await this.stt.transcribeBuffer(pcm, sampleRate ?? this.config.audio.sampleRate, signal);
    this.emit({ type: 'stt_result', result });
    return result;
  }

  /** Corre el turno completo (LLM + herramientas) en la conversación de la sesión y devuelve el texto final. */
  async respond(userText: string, options: RespondOptions): Promise<string> {
    if (!this.assistant) throw new Error('El backend de voz no está inicializado.');
    const result = await this.assistant.respond({
      channel: 'voice',
      text: userText,
      conversationId: options.conversationId,
      createIfMissing: true,
      ...(options.confirmation ? { confirmation: options.confirmation } : {}),
      signal: options.signal,
      stream: Boolean(options.onText),
      onEvent: (event) => this.forward(event, options),
    });
    this.emit({ type: 'llm_response', response: result.text });
    return result.text;
  }

  private forward(event: TurnEvent, options: RespondOptions): void {
    options.onEvent?.(event);
    switch (event.type) {
      case 'text':
        options.onText?.(event.delta);
        break;
      case 'tool_call':
        this.emit({ type: 'tool_call', tool: event.tool, args: event.args });
        break;
      case 'tool_result':
        this.emit({ type: 'tool_result', tool: event.tool, result: event.result });
        break;
      case 'tool_error':
        this.emit({ type: 'error', message: `Error en herramienta ${event.tool}: ${event.message}` });
        break;
      case 'confirmation_required':
        this.emit({ type: 'confirmation_required', tool: event.tool, args: event.args });
        break;
      default:
        break;
    }
  }

  /**
   * La conversación queda guardada aunque el dispositivo se desconecte; esto
   * solo existe para que el servidor avise el fin de la sesión.
   */
  endConversation(conversationId: string): void {
    this.log('debug', `Sesión de voz terminada: ${conversationId}`);
  }

  /**
   * Sintetiza el texto con Piper y transmite PCM 16-bit por `onChunk`.
   * `signal` corta la síntesis cuando el dispositivo vuelve a hablar.
   */
  async synthesize(text: string, options: PiperSpeakOptions = {}): Promise<TTSResult> {
    if (!this.tts) throw new Error('El backend de voz no está inicializado.');
    this.emit({ type: 'tts_started' });
    const result = await this.tts.speak(text, options);
    this.emit({ type: 'tts_finished', bytes: result.bytes, sampleRate: result.sampleRate });
    return result;
  }

  async shutdown(): Promise<void> {
    this.log('info', 'Apagando Voice Backend...');
    await this.stt?.cleanup();
    await this.tts?.cleanup();
    await this.mcp?.disconnect();
    this.log('info', 'Voice Backend apagado');
  }

  getConfig(): VoiceBackendConfig {
    return { ...this.config };
  }
}

export function createVoiceBackend(config?: Partial<VoiceBackendConfig>, deps?: VoiceBackendDeps): VoiceBackend {
  return new VoiceBackend(config, deps);
}
