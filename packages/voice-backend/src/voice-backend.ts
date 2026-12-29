import {
  Assistant,
  ConnectorHub,
  ConversationRepository,
  createLlmClient,
  createMCPClient,
  type ChatImage,
  type LlmClient,
  type SkillSource,
  type ToolProvider,
  type TurnEvent,
  withConnectors,
} from '@social-pilot/assistant';
import {
  ActionService,
  createApprovalsStore,
  createAuditLog,
  createConnectorStore,
  createCredentialsStore,
  createQuotaStore,
  createLogger,
  createPlanner,
  createSkillStore,
  loadConfig as loadCoreConfig,
  type CredentialsStore,
  type Logger,
  type Planner,
} from '@social-pilot/core';

import { loadVoiceConfig } from './config.js';
import { createSpeechToText } from './stt/index.js';
import type { WhisperCppSTT } from './stt/whisper-cpp.js';
import { createPiperTTS, type PiperSpeakOptions, type PiperTTS } from './tts/piper.js';
import { SherpaKokoroTTS } from './tts/sherpa-kokoro.js';
import { SpeechServerTTS, speechServerFromEnv } from './tts/speech-server.js';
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
  /** Herramientas del equipo conectado (volumen, brillo, estado), solo en este turno. */
  tools?: ToolProvider | undefined;
  /** La foto que la persona pidió sacar en esta frase. No se guarda. */
  images?: readonly ChatImage[] | undefined;
};

/** Herramientas del asistente: el cliente MCP real o un doble en las pruebas. */
export type McpConnection = ToolProvider & { connect(): Promise<void>; disconnect(): Promise<void> };
export type SpeechToText = Pick<WhisperCppSTT, 'transcribeBuffer' | 'cleanup'>;
export type TextToSpeech = Pick<PiperTTS, 'speak' | 'cleanup'>;

export type VoiceBackendDeps = {
  credentials?: CredentialsStore;
  llm?: LlmClient;
  repository?: ConversationRepository;
  storageDir?: string;
  timeZone?: string;
  /** Memoria y política de Ajustes; por defecto, las del almacén compartido. */
  planner?: Planner;
  /** Por defecto: cliente MCP según `config.mcp`, whisper.cpp y Piper. */
  mcp?: McpConnection;
  stt?: SpeechToText;
  tts?: TextToSpeech;
  /** Registros JSON; por defecto uno propio con el nivel de la configuración. */
  logger?: Logger;
  /**
   * Conectores MCP externos de Ajustes; por defecto, los del almacén compartido.
   * Lo que escribe queda en la misma cola que aprueba el dashboard. null los apaga.
   */
  connectors?: ConnectorHub | null;
  /** Habilidades de Ajustes; por defecto, las del almacén compartido. null las apaga. */
  skills?: SkillSource | null;
};

/**
 * Voz del asistente: whisper.cpp para transcribir, el núcleo de
 * `@social-pilot/assistant` (LLM + herramientas MCP + conversaciones guardadas)
 * para responder y Piper para hablar.
 */
export class VoiceBackend {
  private readonly config: VoiceBackendConfig;
  private readonly deps: VoiceBackendDeps;
  private readonly logger: Logger;
  private stt: SpeechToText | null = null;
  private tts: TextToSpeech | null = null;
  private mcp: McpConnection | null = null;
  private connectors: ConnectorHub | null = null;
  private assistant: Assistant | null = null;
  private eventCallbacks: EventCallback[] = [];

  constructor(config?: Partial<VoiceBackendConfig>, deps: VoiceBackendDeps = {}) {
    this.config = loadVoiceConfig(config);
    this.deps = deps;
    this.logger = deps.logger ?? createLogger({ service: 'voice-backend', level: this.config.logLevel ?? 'info' });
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
        this.logger.error('Falló un oyente de eventos de voz', { error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  async initialize(): Promise<void> {
    if (this.assistant) return;
    this.logger.info('Inicializando el backend de voz');
    const core = loadCoreConfig();

    const mcp =
      this.deps.mcp ??
      createMCPClient({
        config: { ...this.config.mcp, clientName: 'social-pilot-voice' },
        onError: (err) => this.emit({ type: 'error', message: `MCP: ${err.message}` }),
        onToolList: (tools) => this.logger.info('Herramientas MCP', { tools: tools.map((t) => t.name) }),
      });
    await mcp.connect();
    this.mcp = mcp;

    this.stt = this.deps.stt ?? createSpeechToText({ config: this.config.stt, logger: this.logger });
    this.tts = this.deps.tts ?? this.createTextToSpeech();

    // El LLM se lee de Ajustes > Asistente en cada turno: misma fuente que el dashboard.
    const credentials = this.deps.credentials ?? createCredentialsStore();
    const storageDir = this.deps.storageDir ?? core.storageDir;
    const timeZone = this.deps.timeZone ?? core.timezone;
    this.connectors =
      this.deps.connectors === undefined
        ? new ConnectorHub({
            store: createConnectorStore({ storageDir }),
            credentials,
            queue: (input) =>
              new ActionService({
                approvalsStore: createApprovalsStore(storageDir),
                auditLog: createAuditLog(storageDir),
                quotaStore: createQuotaStore(storageDir),
              }).queueConnectorCall(input),
          })
        : this.deps.connectors;
    this.assistant = new Assistant({
      llm: this.deps.llm ?? createLlmClient({ credentials, onTiming: (timing) => this.logger.info('llm timing', timing) }),
      tools: this.connectors ? withConnectors(mcp, this.connectors) : mcp,
      repository: this.deps.repository ?? new ConversationRepository({ storageDir }),
      planner: this.deps.planner ?? createPlanner({ storageDir, timeZone }),
      ...(this.deps.skills === null ? {} : { skills: this.deps.skills ?? createSkillStore({ storageDir }) }),
      timeZone,
    });

    this.logger.info('Backend de voz listo');
  }

  /**
   * TTS_ENGINE=kokoro: Kokoro en el mismo proceso (sherpa-onnx-node, opcional). TTS_ENGINE=speech-server:
   * voz desde un servidor aparte (Kokoro-FastAPI u otro). Si no, Piper.
   */
  private createTextToSpeech(): TextToSpeech {
    if (this.config.tts.engine === 'kokoro') {
      const kokoro = new SherpaKokoroTTS({ config: this.config.tts, logger: this.logger });
      // Si falla, ya quedó en el registro y la primera respuesta lo vuelve a intentar con el error a la vista.
      kokoro.initialize().catch(() => undefined);
      return kokoro;
    }
    const speech = speechServerFromEnv();
    if (speech && 'error' in speech) this.logger.error('TTS: sigue Piper', { error: speech.error });
    if (speech && !('error' in speech)) return new SpeechServerTTS(speech);
    return createPiperTTS({
      config: this.config.tts,
      onError: (err) => this.emit({ type: 'error', message: `TTS: ${err.message}` }),
    });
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
      ...(options.images ? { images: options.images } : {}),
      signal: options.signal,
      stream: Boolean(options.onText),
      onEvent: (event) => this.forward(event, options),
      ...(options.tools ? { extraTools: options.tools } : {}),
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
    this.logger.debug('Sesión de voz terminada', { conversationId });
  }

  /**
   * Sintetiza el texto con el motor elegido (Piper por defecto) y transmite PCM 16-bit por `onChunk`.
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
    this.logger.info('Apagando el backend de voz');
    await this.stt?.cleanup();
    await this.tts?.cleanup();
    await this.mcp?.disconnect();
    await this.connectors?.close();
    this.connectors = null;
    this.stt = null;
    this.tts = null;
    this.mcp = null;
    this.assistant = null;
    this.logger.info('Backend de voz apagado');
  }

  getConfig(): VoiceBackendConfig {
    return { ...this.config };
  }
}

export function createVoiceBackend(config?: Partial<VoiceBackendConfig>, deps?: VoiceBackendDeps): VoiceBackend {
  return new VoiceBackend(config, deps);
}
