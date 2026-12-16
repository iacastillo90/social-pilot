export type SupportedLanguage = 'es-AR' | 'en-US' | 'es-ES';

export interface VoiceBackendConfig {
  /** Configuración de STT */
  stt: {
    /** Motor: 'whisper-cpp' (usa whisper.cpp) */
    engine: 'whisper-cpp';
    /** Modelo de Whisper: 'tiny', 'base', 'small', 'medium', 'large' */
    model: 'tiny' | 'base' | 'small' | 'medium' | 'large';
    /** Idioma para transcripción */
    language: SupportedLanguage;
    /** Ruta al modelo whisper.cpp (default: env WHISPER_MODEL_PATH) */
    modelPath?: string;
    /** Ruta al binario whisper.cpp (default: env WHISPER_CPP_BIN o `whisper-cli`) */
    binaryPath?: string;
    /** Tiempo máximo de una transcripción en ms (default 120000) */
    timeoutMs?: number;
    /** Umbral de silencio para detener grabación (0-1) */
    silenceThreshold?: number;
    /** Duración máxima de grabación en segundos */
    maxRecordingSeconds?: number;
  };

  /** Configuración de TTS */
  tts: {
    /** Motor: 'piper' (usa piper binary) */
    engine: 'piper';
    /** Voz de Piper (ej: 'es_ES-sharvard-medium') */
    voice: string;
    /** Ruta al binary de piper */
    piperPath?: string;
    /** Directorio de modelos de Piper */
    modelsDir?: string;
    /** Velocidad de habla (0.5 - 2.0) */
    rate?: number;
  };

  /** Configuración de LLM */
  llm: {
    /** Proveedor: 'ollama' (local), 'openai', 'anthropic', 'gemini' */
    provider: 'ollama' | 'openai' | 'anthropic' | 'gemini';
    /** Modelo a usar */
    model: string;
    /** URL base para Ollama (default: http://localhost:11434) */
    baseUrl?: string;
    /** API Key para proveedores remotos */
    apiKey?: string;
    /** Temperature */
    temperature?: number;
    /** System prompt para el asistente de voz */
    systemPrompt?: string;
    /** true si el proveedor exige API key (FreeLLMAPI, OpenAI, etc.) */
    keyRequired?: boolean;
    /** Estilo de autenticación resuelto desde el catálogo de proveedores */
    auth?: 'bearer' | 'anthropic' | 'none-optional';
  };

  /** Configuración de conexión MCP */
  mcp: {
    /** Tipo de conexión: 'stdio' (local) o 'http' (remoto) */
    transport: 'stdio' | 'http';
    /** Para HTTP: URL del servidor MCP */
    httpUrl?: string;
    /** Para HTTP: token Bearer del servidor MCP (MCP_HTTP_TOKEN o mcp-http.token) */
    authToken?: string;
    /** Para stdio: comando para iniciar el servidor MCP (default: 'social-pilot-mcp') */
    stdioCommand?: string;
    /** Argumentos para stdio */
    stdioArgs?: string[];
  };

  /** Audio input */
  audio: {
    /** Sample rate (default: 16000) */
    sampleRate: number;
    /** Canales (default: 1) */
    channels: number;
    /** Device ID para grabación (opcional) */
    deviceId?: string;
  };

  /** Wake word (para Capa 3) */
  wakeWord?: {
    enabled: boolean;
    /** Modelo de wake word (ej: 'hey_jarvis', 'ok_google') */
    model?: string;
    /** Sensibilidad (0-1) */
    sensitivity?: number;
  };

  /** Logging */
  logLevel?: 'debug' | 'info' | 'warn' | 'error';
}

export interface STTResult {
  text: string;
  confidence: number;
  language: string;
  isFinal: boolean;
}

/** Fragmento de audio sintetizado: PCM 16-bit mono en el sample rate del modelo. */
export interface TTSAudioChunk {
  pcm: Buffer;
  sampleRate: number;
}

export interface TTSResult {
  sampleRate: number;
  bytes: number;
  duration: number;
}

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface LLMResponse {
  content: string;
  toolCalls?: ToolCall[];
}

export interface MCPTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface VoiceIntent {
  intent: string;
  confidence: number;
  entities: Record<string, string>;
  rawText: string;
}

export type VoiceBackendEvent =
  | { type: 'listening_started' }
  | { type: 'listening_stopped' }
  | { type: 'stt_result'; result: STTResult }
  | { type: 'intent_parsed'; intent: VoiceIntent }
  | { type: 'mcp_tool_call'; tool: string; args: Record<string, unknown> }
  | { type: 'mcp_tool_result'; tool: string; result: string }
  | { type: 'llm_response'; response: string }
  | { type: 'tts_started' }
  | { type: 'tts_finished'; bytes: number; sampleRate: number }
  | { type: 'error'; message: string }
  | { type: 'wake_word_detected' };

export type EventCallback = (event: VoiceBackendEvent) => void;