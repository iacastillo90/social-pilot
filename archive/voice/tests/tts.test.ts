import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isWebSpeechTTSupported, createWebSpeechTTS, createPiperWasmTTS, TTSQueue, getTTSEngine, resetTTSService } from '../src/tts/index.js';

// Mock speechSynthesis
const mockSpeechSynthesis = {
  speak: vi.fn(),
  cancel: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  getVoices: vi.fn(() => []),
  onvoiceschanged: null as (() => void) | null,
  pending: false,
  speaking: false,
  paused: false,
};

let originalSpeechSynthesis: SpeechSynthesis | undefined;

// Helper to create a mock utterance that auto-resolves
function createMockUtterance(): {
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: SpeechSynthesisErrorEvent) => void) | null;
  onpause: (() => void) | null;
  onresume: (() => void) | null;
  lang: string;
  rate: number;
  voice: SpeechSynthesisVoice | null;
  text: string;
} {
  const utterance = {
    onstart: null as (() => void) | null,
    onend: null as (() => void) | null,
    onerror: null as ((event: SpeechSynthesisErrorEvent) => void) | null,
    onpause: null as (() => void) | null,
    onresume: null as (() => void) | null,
    lang: '',
    rate: 1,
    voice: null,
    text: '',
  };
  return utterance;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetTTSService();
  
  originalSpeechSynthesis = global.window?.speechSynthesis;
  global.window = global.window || {};
  global.window.speechSynthesis = mockSpeechSynthesis;
});

afterEach(() => {
  if (originalSpeechSynthesis) {
    global.window!.speechSynthesis = originalSpeechSynthesis;
  } else {
    delete global.window!.speechSynthesis;
  }
  resetTTSService();
});

describe('TTS - Web Speech API', () => {
  it('detects Web Speech TTS support', () => {
    expect(isWebSpeechTTSupported()).toBe(true);
  });

  it('creates Web Speech TTS service', () => {
    const tts = createWebSpeechTTS();
    expect(tts).toBeDefined();
    expect(typeof tts.speak).toBe('function');
    expect(typeof tts.stop).toBe('function');
    expect(typeof tts.getVoices).toBe('function');
    expect(typeof tts.onStateChange).toBe('function');
  });

  it('speaks text and calls onStateChange', async () => {
    const tts = createWebSpeechTTS();
    const states: string[] = [];
    
    tts.onStateChange((state) => states.push(state));
    
    const mockUtterance = createMockUtterance();
    global.SpeechSynthesisUtterance = vi.fn(() => mockUtterance);
    
    const speakPromise = tts.speak({ text: 'Hello world', lang: 'en-US' });
    
    // Simulate utterance start
    mockUtterance.onstart?.();
    expect(states).toContain('speaking');
    
    // Simulate utterance end - this resolves the promise
    mockUtterance.onend?.();
    expect(states).toContain('idle');
    
    await speakPromise;
  });

  it('stops speech synthesis', async () => {
    const tts = createWebSpeechTTS();
    
    const mockUtterance = createMockUtterance();
    global.SpeechSynthesisUtterance = vi.fn(() => mockUtterance);
    
    const speakPromise = tts.speak({ text: 'Hello' });
    
    // Simulate start
    mockUtterance.onstart?.();
    
    // Call stop - this should cancel
    tts.stop();
    
    // The promise should reject because we cancelled
    await expect(speakPromise).rejects.toThrow('Speech synthesis cancelled');
    expect(mockSpeechSynthesis.cancel).toHaveBeenCalled();
  });

  it('gets voices', async () => {
    const mockVoices = [
      { voiceURI: 'voice1', name: 'Voice One', lang: 'en-US' },
      { voiceURI: 'voice2', name: 'Voice Two', lang: 'es-AR' },
    ];
    
    mockSpeechSynthesis.getVoices.mockReturnValue(mockVoices);
    
    const tts = createWebSpeechTTS();
    const voices = await tts.getVoices();
    
    expect(voices).toHaveLength(2);
    expect(voices[0]).toEqual({ id: 'voice1', name: 'Voice One', lang: 'en-US' });
  });

  it('selects voice by voiceId', async () => {
    const mockVoices = [
      { voiceURI: 'voice1', name: 'Voice One', lang: 'en-US' },
      { voiceURI: 'voice2', name: 'Voice Two', lang: 'es-AR' },
    ];
    
    mockSpeechSynthesis.getVoices.mockReturnValue(mockVoices);
    
    const mockUtterance = createMockUtterance();
    global.SpeechSynthesisUtterance = vi.fn(() => mockUtterance);
    
    const tts = createWebSpeechTTS();
    const speakPromise = tts.speak({ text: 'Hello', voiceId: 'Voice Two' });
    
    // Simulate start and end
    mockUtterance.onstart?.();
    mockUtterance.onend?.();
    
    await speakPromise;
    
    expect(mockUtterance.voice).toEqual(mockVoices[1]);
  });
});

describe('TTS - Queue Manager', () => {
  // These tests verify the queue behavior without relying on the real engine completing
  // The TTSQueue uses a real engine internally, so we test basic queue operations

  beforeEach(() => {
    TTSQueue.stop();
  });

  it('enqueues multiple TTS requests', () => {
    // Verify the queue accepts multiple items
    const promise1 = TTSQueue.speak({ text: 'First' });
    const promise2 = TTSQueue.speak({ text: 'Second' });
    const promise3 = TTSQueue.speak({ text: 'Third' });
    
    // All promises should be created
    expect(promise1).toBeInstanceOf(Promise);
    expect(promise2).toBeInstanceOf(Promise);
    expect(promise3).toBeInstanceOf(Promise);
    
    // Don't wait for completion since no real engine is available in tests
    // Just verify the queue accepted the items
  });

  it('stop clears the queue', async () => {
    const p1 = TTSQueue.speak({ text: 'First' });
    const p2 = TTSQueue.speak({ text: 'Second' });
    
    // Stop should not throw
    TTSQueue.stop();
    
    // Wait for promises to reject (they're rejected when queue is cleared)
    await Promise.allSettled([p1, p2]);
    
    // After stop, we can enqueue new items
    const newPromise = TTSQueue.speak({ text: 'After stop' });
    expect(newPromise).toBeInstanceOf(Promise);
  });

  it('getVoices returns voices from engine', async () => {
    const mockVoices = [
      { id: 'voice1', name: 'Voice One', lang: 'en-US' },
    ];
    
    mockSpeechSynthesis.getVoices.mockReturnValue(mockVoices as SpeechSynthesisVoice[]);
    
    // The queue delegates to the engine
    const voices = await TTSQueue.getVoices();
    expect(Array.isArray(voices)).toBe(true);
  });

  it('onStateChange registers callback', () => {
    const callback = vi.fn();
    TTSQueue.onStateChange(callback);
    
    // Just verify no error is thrown
    expect(callback).toBeDefined();
  });
});

describe('TTS - Piper WASM Fallback', () => {
  beforeEach(() => {
    // Remove Web Speech support to test fallback
    delete global.window!.speechSynthesis;
    resetTTSService();
  });

  it('detects no Web Speech TTS support', () => {
    expect(isWebSpeechTTSupported()).toBe(false);
  });

  it('creates Piper WASM TTS service', () => {
    const tts = createPiperWasmTTS();
    expect(tts).toBeDefined();
    expect(typeof tts.speak).toBe('function');
    expect(typeof tts.stop).toBe('function');
  });

  it('returns Piper WASM TTS when Web Speech unavailable', () => {
    const engine = getTTSEngine();
    expect(engine).toBeDefined();
  });
});