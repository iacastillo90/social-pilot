import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isWebSpeechSupported, createWebSpeechSTT, createWhisperWasmSTT, getSTTService, resetSTTService } from '../src/stt/index.js';
import type { STTResult, STTConfig } from '../src/types.js';

// Mock SpeechRecognition
interface MockSpeechRecognitionEvent {
  results: SpeechRecognitionResultList;
  resultIndex: number;
}

interface MockSpeechRecognitionErrorEvent {
  error: string;
  message: string;
}

const mockSpeechRecognition = {
  continuous: true,
  interimResults: true,
  lang: '',
  start: vi.fn(),
  stop: vi.fn(),
  abort: vi.fn(),
  onresult: null as ((event: MockSpeechRecognitionEvent) => void) | null,
  onerror: null as ((event: MockSpeechRecognitionErrorEvent) => void) | null,
  onend: null as (() => void) | null,
  onstart: null as (() => void) | null,
};

let OriginalSpeechRecognition: typeof SpeechRecognition | undefined;
let OriginalWebkitSpeechRecognition: typeof SpeechRecognition | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  resetSTTService();
  
  // Save originals
  OriginalSpeechRecognition = global.window?.SpeechRecognition;
  OriginalWebkitSpeechRecognition = global.window?.webkitSpeechRecognition;
  
  // Mock window.SpeechRecognition
  global.window = global.window || {};
  global.window.SpeechRecognition = vi.fn(() => mockSpeechRecognition);
  global.window.webkitSpeechRecognition = undefined;
});

afterEach(() => {
  // Restore originals
  if (OriginalSpeechRecognition) {
    global.window!.SpeechRecognition = OriginalSpeechRecognition;
  } else {
    delete global.window!.SpeechRecognition;
  }
  
  if (OriginalWebkitSpeechRecognition) {
    global.window!.webkitSpeechRecognition = OriginalWebkitSpeechRecognition;
  } else {
    delete global.window!.webkitSpeechRecognition;
  }
  
  resetSTTService();
});

describe('STT - Web Speech API', () => {
  it('detects Web Speech API support', () => {
    expect(isWebSpeechSupported()).toBe(true);
  });

  it('creates Web Speech STT service', () => {
    const stt = createWebSpeechSTT();
    expect(stt).toBeDefined();
    expect(typeof stt.start).toBe('function');
    expect(typeof stt.stop).toBe('function');
    expect(typeof stt.onResult).toBe('function');
    expect(typeof stt.onError).toBe('function');
  });

  it('starts recognition with config', async () => {
    const stt = createWebSpeechSTT();
    const config: STTConfig = { lang: 'es-AR' };
    
    await stt.start(config);
    
    expect(mockSpeechRecognition.start).toHaveBeenCalled();
    expect(mockSpeechRecognition.lang).toBe('es-AR');
  });

  it('stops recognition', async () => {
    const stt = createWebSpeechSTT();
    
    await stt.start({ lang: 'es-AR' });
    await stt.stop();
    
    expect(mockSpeechRecognition.stop).toHaveBeenCalled();
  });

  it('emits interim results via onResult callback', async () => {
    const stt = createWebSpeechSTT();
    const results: STTResult[] = [];
    
    stt.onResult((result) => results.push(result));
    await stt.start({ lang: 'es-AR' });
    
    // Simulate onresult event with interim result
    const mockEvent = {
      results: [
        { 0: { transcript: 'hola', confidence: 0.8 }, isFinal: false },
      ],
      resultIndex: 0,
    };
    
    mockSpeechRecognition.onresult?.(mockEvent);
    
    expect(results).toHaveLength(1);
    expect(results[0].transcript).toBe('hola');
    expect(results[0].isFinal).toBe(false);
    expect(results[0].engine).toBe('web-speech');
  });

  it('emits final results via onResult callback', async () => {
    const stt = createWebSpeechSTT();
    const results: STTResult[] = [];
    
    stt.onResult((result) => results.push(result));
    await stt.start({ lang: 'es-AR' });
    
    // Simulate onresult event with final result
    const mockEvent = {
      results: [
        { 0: { transcript: 'hola mundo', confidence: 0.95 }, isFinal: true },
      ],
      resultIndex: 0,
    };
    
    mockSpeechRecognition.onresult?.(mockEvent);
    
    expect(results).toHaveLength(1);
    expect(results[0].transcript).toBe('hola mundo');
    expect(results[0].isFinal).toBe(true);
    expect(results[0].confidence).toBe(0.95);
  });

  it('emits error via onError callback for permission denied', async () => {
    const stt = createWebSpeechSTT();
    const errors: Array<{ code: string; message: string }> = [];
    
    stt.onError((error) => errors.push(error));
    await stt.start({ lang: 'es-AR' });
    
    // Simulate onerror event
    const mockEvent = { error: 'not-allowed', message: 'Permission denied' };
    mockSpeechRecognition.onerror?.(mockEvent);
    
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe('PERMISSION_DENIED');
  });

  it('emits error via onError callback for no speech', async () => {
    const stt = createWebSpeechSTT();
    const errors: Array<{ code: string; message: string }> = [];
    
    stt.onError((error) => errors.push(error));
    await stt.start({ lang: 'es-AR' });
    
    const mockEvent = { error: 'no-speech', message: 'No speech detected' };
    mockSpeechRecognition.onerror?.(mockEvent);
    
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe('NO_SPEECH');
  });
});

describe('STT - Unified Facade', () => {
  it('returns Web Speech STT when supported', () => {
    const service = getSTTService();
    expect(service).toBeDefined();
  });

  it('returns same instance on subsequent calls', () => {
    const service1 = getSTTService();
    const service2 = getSTTService();
    expect(service1).toBe(service2);
  });
});

describe('STT - Whisper WASM Fallback', () => {
  beforeEach(() => {
    // Remove Web Speech support to test fallback
    delete global.window!.SpeechRecognition;
    delete global.window!.webkitSpeechRecognition;
    resetSTTService();
  });

  it('detects no Web Speech support', () => {
    expect(isWebSpeechSupported()).toBe(false);
  });

  it('creates Whisper WASM STT service', () => {
    const stt = createWhisperWasmSTT();
    expect(stt).toBeDefined();
    expect(typeof stt.start).toBe('function');
    expect(typeof stt.stop).toBe('function');
  });

  it('returns Whisper WASM STT when Web Speech unavailable', () => {
    const service = getSTTService();
    expect(service).toBeDefined();
  });
});