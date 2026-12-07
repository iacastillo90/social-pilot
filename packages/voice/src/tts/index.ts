import type { TTSService, TTSOptions } from '../types.js';
import { isWebSpeechTTSupported, createWebSpeechTTS } from './web-speech.js';
import { createPiperWasmTTS } from './piper-wasm.js';

interface QueuedTTSOptions extends TTSOptions {
  resolve: () => void;
  reject: (error: Error) => void;
}

let ttsInstance: TTSService | null = null;
let currentEngine: 'web-speech' | 'piper-wasm' | null = null;

const queue: QueuedTTSOptions[] = [];
let isProcessing = false;
let queueStateCallback: ((state: 'idle' | 'speaking' | 'paused') => void) | null = null;

function setQueueState(state: 'idle' | 'speaking' | 'paused'): void {
  if (queueStateCallback) {
    queueStateCallback(state);
  }
}

async function processQueue(): Promise<void> {
  if (isProcessing || queue.length === 0) return;
  
  isProcessing = true;
  const engine = getTTSService();
  
  while (queue.length > 0) {
    const item = queue.shift()!;
    
    try {
      setQueueState('speaking');
      await engine.speak(item);
      item.resolve();
    } catch (error) {
      item.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }
  
  isProcessing = false;
  setQueueState('idle');
}

function getTTSService(): TTSService {
  if (ttsInstance) return ttsInstance;
  
  if (isWebSpeechTTSupported()) {
    ttsInstance = createWebSpeechTTS();
    currentEngine = 'web-speech';
  } else {
    ttsInstance = createPiperWasmTTS();
    currentEngine = 'piper-wasm';
  }
  
  // Forward state changes from the engine to the queue state callback
  ttsInstance.onStateChange((state) => {
    setQueueState(state);
  });
  
  return ttsInstance;
}

export const TTSQueue: TTSService = {
  async speak(options: TTSOptions): Promise<void> {
    return new Promise((resolve, reject) => {
      queue.push({ ...options, resolve, reject });
      processQueue();
    });
  },
  
  stop(): void {
    const engine = getTTSService();
    engine.stop();
    
    // Reject all pending queue items
    for (const item of queue) {
      item.reject(new Error('Queue stopped'));
    }
    queue.length = 0;
    isProcessing = false;
    setQueueState('idle');
  },
  
  async getVoices(): Promise<Array<{ id: string; name: string; lang: string }>> {
    const engine = getTTSService();
    return engine.getVoices();
  },
  
  onStateChange(callback: (state: 'idle' | 'speaking' | 'paused') => void): void {
    queueStateCallback = callback;
  },
};

export function getTTSEngine(): TTSService {
  return getTTSService();
}

export function getCurrentTTSEngine(): 'web-speech' | 'piper-wasm' | null {
  return currentEngine;
}

export function resetTTSService(): void {
  ttsInstance = null;
  currentEngine = null;
  queue.length = 0;
  isProcessing = false;
  queueStateCallback = null;
}

export { isWebSpeechTTSupported, createWebSpeechTTS, createPiperWasmTTS };