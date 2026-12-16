import type { STTService, STTResult, STTConfig } from '../types.js';

interface SpeechRecognitionEvent extends Event {
  results: SpeechRecognitionResultList;
  resultIndex: number;
}

interface SpeechRecognitionErrorEvent extends Event {
  error: string;
  message: string;
}

interface SpeechRecognitionStatic {
  new (): SpeechRecognition;
}

interface SpeechRecognition extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}

declare global {
  interface Window {
    SpeechRecognition: SpeechRecognitionStatic;
    webkitSpeechRecognition: SpeechRecognitionStatic;
  }
}

function getSpeechRecognitionConstructor(): SpeechRecognitionStatic | null {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
}

export function isWebSpeechSupported(): boolean {
  return getSpeechRecognitionConstructor() !== null;
}

export function createWebSpeechSTT(): STTService {
  const Recognition = getSpeechRecognitionConstructor();
  
  if (!Recognition) {
    throw new Error('Web Speech API not supported');
  }
  
  const recognition = new Recognition();
  let resultCallback: ((result: STTResult) => void) | null = null;
  let errorCallback: ((error: { code: string; message: string }) => void) | null = null;
  let isStarted = false;
  
  recognition.continuous = true;
  recognition.interimResults = true;
  
  recognition.onresult = (event: SpeechRecognitionEvent) => {
    if (!resultCallback) return;
    
    const result = event.results[event.resultIndex];
    if (!result || result.length === 0) return;
    
    const firstResult = result[0];
    if (!firstResult) return;
    
    const transcript = firstResult.transcript;
    const isFinal = result.isFinal;
    const confidence = firstResult.confidence ?? (isFinal ? 0.9 : 0.5);
    
    resultCallback({
      transcript,
      isFinal,
      confidence,
      engine: 'web-speech',
    });
  };
  
  recognition.onerror = (event: SpeechRecognitionErrorEvent) => {
    if (!errorCallback) return;
    
    let code = 'UNKNOWN_ERROR';
    switch (event.error) {
      case 'no-speech':
        code = 'NO_SPEECH';
        break;
      case 'audio-capture':
        code = 'AUDIO_CAPTURE';
        break;
      case 'not-allowed':
        code = 'PERMISSION_DENIED';
        break;
      case 'network':
        code = 'NETWORK_ERROR';
        break;
      case 'aborted':
        code = 'ABORTED';
        break;
      default:
        code = 'RECOGNITION_ERROR';
    }
    
    errorCallback({
      code,
      message: event.message ?? event.error,
    });
  };
  
  recognition.onend = () => {
    isStarted = false;
  };
  
  return {
    async start(config: STTConfig): Promise<void> {
      if (isStarted) return;
      
      recognition.lang = config.lang;
      recognition.start();
      isStarted = true;
    },
    
    async stop(): Promise<void> {
      if (!isStarted) return;
      
      recognition.stop();
      isStarted = false;
    },
    
    onResult(callback: (result: STTResult) => void): void {
      resultCallback = callback;
    },
    
    onError(callback: (error: { code: string; message: string }) => void): void {
      errorCallback = callback;
    },
  };
}