import type { STTService } from '../types.js';
import { isWebSpeechSupported, createWebSpeechSTT } from './web-speech.js';
import { createWhisperWasmSTT } from './whisper-wasm.js';

let sttInstance: STTService | null = null;
let currentEngine: 'web-speech' | 'whisper-wasm' | null = null;

export function getSTTService(): STTService {
  if (sttInstance) return sttInstance;
  
  if (isWebSpeechSupported()) {
    sttInstance = createWebSpeechSTT();
    currentEngine = 'web-speech';
  } else {
    sttInstance = createWhisperWasmSTT();
    currentEngine = 'whisper-wasm';
  }
  
  return sttInstance;
}

export function getCurrentEngine(): 'web-speech' | 'whisper-wasm' | null {
  return currentEngine;
}

export function resetSTTService(): void {
  sttInstance = null;
  currentEngine = null;
}

export { isWebSpeechSupported, createWebSpeechSTT, createWhisperWasmSTT };