import { createCredentialsStore, type CredentialsStore } from '@social-pilot/core';
import type {
  VoiceBackendConfig,
  VoiceBackendEvent,
  EventCallback,
  VoiceIntent,
  STTResult,
  TTSResult,
} from './types.js';
import { loadVoiceConfig, resolveVoiceLlmConfig } from './config.js';
import { WhisperCppSTT, createWhisperCppSTT } from './stt/whisper-cpp.js';
import { PiperTTS, createPiperTTS, type PiperSpeakOptions } from './tts/piper.js';
import { LLMService, createLLMService } from './llm/index.js';
import { MCPClient, createMCPClient } from './mcp/client.js';
import { ConversationStore } from './conversation.js';
import { runAssistantTurn } from './assistant-turn.js';

/** Conversación del modo micrófono local (sin WebSocket). */
const LOCAL_CONVERSATION_ID = 'local';

export type RespondOptions = {
  /** Una conversación por conexión o dispositivo: los historiales nunca se mezclan. */
  conversationId: string;
  /** Cancela el LLM y las herramientas en curso (barge-in o desconexión). */
  signal?: AbortSignal | undefined;
};

export class VoiceBackend {
  private config: VoiceBackendConfig;
  private stt: WhisperCppSTT | null = null;
  private tts: PiperTTS | null = null;
  private llm: LLMService | null = null;
  private mcp: MCPClient | null = null;
  private readonly credentials: CredentialsStore;
  private eventCallbacks: EventCallback[] = [];
  private isListening = false;
  private currentIntent: VoiceIntent | null = null;
  private readonly conversations = new ConversationStore({
    systemPrompt: () => this.llm?.systemPrompt() ?? '',
  });

  constructor(config?: Partial<VoiceBackendConfig>, deps: { credentials?: CredentialsStore } = {}) {
    this.config = loadVoiceConfig(config);
    this.credentials = deps.credentials ?? createCredentialsStore();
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
    const configLevel = levels[this.config.logLevel ?? 'info'];
    const msgLevel = levels[level];
    
    if (msgLevel >= configLevel) {
      console[level === 'debug' ? 'log' : level](`[VoiceBackend] ${message}`);
    }
  }

  async initialize(): Promise<void> {
    this.log('info', 'Inicializando Voice Backend...');

    // El asistente se configura en Ajustes: misma fuente que el dashboard.
    try {
      this.config.llm = await resolveVoiceLlmConfig(this.credentials, this.config.llm);
    } catch (error) {
      this.log('warn', `No se pudo leer la configuración del asistente: ${error instanceof Error ? error.message : String(error)}`);
    }

    // Initialize MCP client
    this.mcp = createMCPClient({
      config: this.config.mcp,
      onError: (err) => this.emit({ type: 'error', message: `MCP: ${err.message}` }),
      onToolList: (tools) => this.log('info', `MCP tools loaded: ${tools.map(t => t.name).join(', ')}`),
    });
    
    await this.mcp.connect();
    
    // Initialize STT
    this.stt = createWhisperCppSTT({
      config: this.config.stt,
      onResult: (result) => this.handleSTTResult(result),
      onError: (err) => this.emit({ type: 'error', message: `STT: ${err.message}` }),
    });
    
    // Initialize TTS
    this.tts = createPiperTTS({
      config: this.config.tts,
      onError: (err) => this.emit({ type: 'error', message: `TTS: ${err.message}` }),
    });
    
    // Initialize LLM with MCP tools
    const mcpTools = this.mcp?.getTools().map(t => ({
      name: t.name,
      description: t.description,
      parameters: t.inputSchema,
    })) ?? [];
    
    this.llm = createLLMService({
      config: this.config.llm,
      onError: (err) => this.emit({ type: 'error', message: `LLM: ${err.message}` }),
      tools: mcpTools,
    });
    
    this.log('info', 'Voice Backend inicializado correctamente');
  }

  async startListening(): Promise<void> {
    if (this.isListening) return;

    await this.stt?.start();

    this.isListening = true;
    this.emit({ type: 'listening_started' });
    this.log('info', 'Escuchando...');
  }

  /** Transcribe PCM 16-bit mono que llega por WebSocket (sin micrófono local). */
  async transcribeAudio(pcm: Buffer, sampleRate?: number): Promise<STTResult> {
    if (!this.stt) throw new Error('El backend de voz no está inicializado.');
    return this.stt.transcribeBuffer(pcm, sampleRate ?? this.config.audio.sampleRate);
  }

  /** Corre el turno completo (LLM + herramientas MCP) en su conversación y devuelve el texto final. */
  async respond(userText: string, options: RespondOptions): Promise<string> {
    const llm = this.llm;
    const mcp = this.mcp;
    if (!llm || !mcp) throw new Error('El backend de voz no está inicializado.');

    const response = await runAssistantTurn({
      conversation: this.conversations.get(options.conversationId),
      userText,
      signal: options.signal,
      complete: (messages, opts) => llm.complete(messages, opts),
      callTool: (name, args, opts) => mcp.callTool(name, args, opts),
      onEvent: (event) => {
        if (event.type === 'tool_call') this.emit({ type: 'mcp_tool_call', tool: event.tool, args: event.args });
        else if (event.type === 'tool_result') this.emit({ type: 'mcp_tool_result', tool: event.tool, result: event.result });
        else this.emit({ type: 'error', message: `Error en herramienta ${event.tool}: ${event.message}` });
      },
    });
    this.emit({ type: 'llm_response', response });
    return response;
  }

  /** Libera el historial de una conversación (p. ej. cuando el dispositivo se desconecta). */
  endConversation(conversationId: string): void {
    this.conversations.end(conversationId);
  }

  /**
   * Sintetiza el texto con Piper y transmite PCM 16-bit por `onChunk`.
   * `signal` permite cortar la síntesis cuando el dispositivo vuelve a hablar.
   */
  async synthesize(text: string, options: PiperSpeakOptions = {}): Promise<TTSResult> {
    if (!this.tts) throw new Error('El backend de voz no está inicializado.');
    return this.tts.speak(text, options);
  }

  async stopListening(): Promise<void> {
    if (!this.isListening) return;
    
    this.isListening = false;
    await this.stt?.stop();
    this.emit({ type: 'listening_stopped' });
    this.log('info', 'Dejé de escuchar');
  }

  private async handleSTTResult(result: import('./types.js').STTResult): Promise<void> {
    this.log('debug', `STT: "${result.text}" (confidence: ${result.confidence})`);
    
    if (!result.isFinal || !result.text.trim()) return;
    
    this.emit({ type: 'stt_result', result });
    
    // Parse intent
    const intent = await this.parseIntent(result.text);
    this.currentIntent = intent;
    this.emit({ type: 'intent_parsed', intent });
    
    // Process through LLM
    await this.processWithLLM(result.text);
  }

  private async parseIntent(text: string): Promise<VoiceIntent> {
    // Simple intent parsing - in production use a proper NLU
    const lowerText = text.toLowerCase();
    
    const intents: Array<{ intent: VoiceIntent['intent']; patterns: RegExp[] }> = [
      { intent: 'quota', patterns: [/cupo|cuota|disponible|límite|cuántos?/] },
      { intent: 'draft_post', patterns: [/post|publicar|publicación|borrador.*post/] },
      { intent: 'draft_message', patterns: [/mensaje|responder|contestar|inbox/] },
      { intent: 'draft_profile', patterns: [/perfil|actualizar perfil|cambiar perfil/] },
      { intent: 'list_pending', patterns: [/pendiente|esperando|cola|qué hay/] },
      { intent: 'execute_approved', patterns: [/ejecutar|aprobar|publicar ya|mandar/] },
      { intent: 'reject', patterns: [/rechazar|rechaza|descarta|cancela/] },
    ];
    
    for (const { intent, patterns } of intents) {
      for (const pattern of patterns) {
        if (pattern.test(lowerText)) {
          return {
            intent,
            confidence: 0.8,
            entities: this.extractEntities(text, intent),
            rawText: text,
          };
        }
      }
    }
    
    return {
      intent: 'unknown',
      confidence: 0.3,
      entities: {},
      rawText: text,
    };
  }

  private extractEntities(text: string, intent: string): Record<string, string> {
    const entities: Record<string, string> = {};
    
    // Extract topic for posts
    if (intent === 'draft_post') {
      const topicMatch = text.match(/(?:sobre|de|acerca de)\s+(.+)/i);
      if (topicMatch && topicMatch[1]) entities.topic = topicMatch[1].trim();
    }
    
    // Extract recipient for messages
    if (intent === 'draft_message') {
      const recipientMatch = text.match(/(?:a|para)\s+([^,.]+)/i);
      if (recipientMatch && recipientMatch[1]) entities.recipient = recipientMatch[1].trim();
    }
    
    return entities;
  }

  private async processWithLLM(userText: string): Promise<void> {
    try {
      const response = await this.respond(userText, { conversationId: LOCAL_CONVERSATION_ID });
      await this.speak(response);
    } catch (error) {
      this.emit({ type: 'error', message: `LLM processing error: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  private async speak(text: string): Promise<void> {
    if (!this.tts || !text.trim()) return;

    this.emit({ type: 'tts_started' });
    this.log('debug', `TTS: "${text}"`);

    try {
      const speakOptions = this.config.tts.rate !== undefined ? { rate: this.config.tts.rate } : {};
      const result = await this.tts.speak(text, speakOptions);
      this.emit({ type: 'tts_finished', bytes: result.bytes, sampleRate: result.sampleRate });
    } catch (error) {
      this.emit({ type: 'error', message: `TTS error: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  async shutdown(): Promise<void> {
    this.log('info', 'Apagando Voice Backend...');
    
    await this.stopListening();
    
    await this.stt?.cleanup();
    await this.tts?.cleanup();
    await this.mcp?.disconnect();
    
    this.log('info', 'Voice Backend apagado');
  }

  // Public API for external control
  getConfig(): VoiceBackendConfig {
    return { ...this.config };
  }

  isActive(): boolean {
    return this.isListening;
  }
}

export function createVoiceBackend(config?: Partial<VoiceBackendConfig>): VoiceBackend {
  return new VoiceBackend(config);
}