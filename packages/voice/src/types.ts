export type SupportedLanguage = 'es-AR' | 'en-US';

export type VoiceIntent =
  | 'quota'
  | 'draft_post'
  | 'draft_message'
  | 'draft_profile'
  | 'list_pending'
  | 'execute_approved'
  | 'reject';

export interface VoiceCommand {
  intent: VoiceIntent;
  confidence: number;
  entities: Record<string, string>;
  rawTranscript: string;
}

export interface STTResult {
  transcript: string;
  isFinal: boolean;
  confidence: number;
  engine: 'web-speech' | 'whisper-wasm';
}

export interface TTSOptions {
  text: string;
  voiceId?: string;
  lang?: SupportedLanguage;
  rate?: number;
}

export interface STTConfig {
  lang: SupportedLanguage;
}

export interface STTService {
  start(config: STTConfig): Promise<void>;
  stop(): Promise<void>;
  onResult(callback: (result: STTResult) => void): void;
  onError(callback: (error: { code: string; message: string }) => void): void;
}

export interface TTSService {
  speak(options: TTSOptions): Promise<void>;
  stop(): void;
  getVoices(): Promise<Array<{ id: string; name: string; lang: string }>>;
  onStateChange(callback: (state: 'idle' | 'speaking' | 'paused') => void): void;
}

export interface VoiceOption {
  id: string;
  name: string;
  lang: string;
}

export interface ParserRule {
  intent: VoiceIntent;
  pattern: RegExp;
  extract: (match: RegExpMatchArray | null) => Record<string, string>;
}

export interface CommandParser {
  parse(transcript: string): Promise<VoiceCommand>;
  registerIntentRule(intent: VoiceIntent, pattern: RegExp, extract?: (match: RegExpMatchArray | null) => Record<string, string>): void;
}