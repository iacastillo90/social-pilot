import { createCredentialsStore, type CredentialsStore } from '@social-pilot/core';
import type {
  VoiceBackendConfig,
  VoiceBackendEvent,
  EventCallback,
  VoiceIntent,
  LLMMessage,
  STTResult,
} from './types.js';
import { loadVoiceConfig, resolveVoiceLlmConfig } from './config.js';
import { WhisperCppSTT, createWhisperCppSTT } from './stt/whisper-cpp.js';
import { PiperTTS, createPiperTTS } from './tts/piper.js';
import { LLMService, createLLMService } from './llm/index.js';
import { MCPClient, createMCPClient } from './mcp/client.js';

const MAX_TOOL_ROUNDS = 5;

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
  private conversationHistory: LLMMessage[] = [];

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

  /** Corre el turno completo (LLM + herramientas MCP) y devuelve el texto final. */
  async respond(userText: string): Promise<string> {
    const response = await this.runConversation(userText);
    this.emit({ type: 'llm_response', response });
    return response;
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
      const response = await this.runConversation(userText);
      this.emit({ type: 'llm_response', response });
      await this.speak(response);
    } catch (error) {
      this.emit({ type: 'error', message: `LLM processing error: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  private async runConversation(userText: string): Promise<string> {
    const llm = this.llm;
    const mcp = this.mcp;
    if (!llm || !mcp) throw new Error('El backend de voz no está inicializado.');

    let response = await llm.chat(userText);

    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      if (!response.toolCalls || response.toolCalls.length === 0) {
        return response.content;
      }

      for (const toolCall of response.toolCalls) {
        this.emit({ type: 'mcp_tool_call', tool: toolCall.name, args: toolCall.arguments });

        try {
          const result = await mcp.callTool(toolCall.name, toolCall.arguments);
          this.emit({ type: 'mcp_tool_result', tool: toolCall.name, result });
          llm.addToolResult(toolCall.id, result);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.emit({ type: 'error', message: `Error en herramienta ${toolCall.name}: ${message}` });
          llm.addToolResult(toolCall.id, JSON.stringify({ error: message }));
        }
      }

      response = await llm.chat();
    }

    throw new Error('El asistente encadenó demasiadas llamadas a herramientas.');
  }

  private async speak(text: string): Promise<void> {
    if (!this.tts || !text.trim()) return;
    
    this.emit({ type: 'tts_started' });
    this.log('debug', `TTS: "${text}"`);
    
    try {
      const speakOptions = this.config.tts.rate !== undefined ? { rate: this.config.tts.rate } : {};
      const result = await this.tts.speak(text, speakOptions);
      this.emit({ type: 'tts_finished', path: result.audioPath });
      
      // Play audio (would need platform-specific implementation)
      await this.playAudio(result.audioPath);
    } catch (error) {
      this.emit({ type: 'error', message: `TTS error: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  private async playAudio(audioPath: string): Promise<void> {
    // Platform-specific audio playback
    // Linux: aplay, paplay, or ffplay
    // macOS: afplay
    // Windows: powershell or custom
    
    const { spawn } = await import('child_process');
    
    return new Promise((resolve, reject) => {
      const platform = process.platform;
      let cmd: string;
      let args: string[];
      
      if (platform === 'darwin') {
        cmd = 'afplay';
        args = [audioPath];
      } else if (platform === 'win32') {
        cmd = 'powershell';
        args = ['-c', `(New-Object Media.SoundPlayer "${audioPath}").PlaySync()`];
      } else {
        cmd = 'aplay';
        args = [audioPath];
      }
      
      const proc = spawn(cmd, args);
      proc.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Audio playback failed with code ${code}`));
      });
      proc.on('error', reject);
    });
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