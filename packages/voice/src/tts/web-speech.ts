import type { TTSService, TTSOptions } from '../types.js';

export function isWebSpeechTTSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function createWebSpeechTTS(): TTSService {
  if (!isWebSpeechTTSupported()) {
    throw new Error('Web Speech API not supported');
  }
  
  let stateCallback: ((state: 'idle' | 'speaking' | 'paused') => void) | null = null;
  let _currentUtterance: SpeechSynthesisUtterance | null = null;
  let _currentResolve: (() => void) | null = null;
  let _currentReject: ((error: Error) => void) | null = null;
  
  function setState(state: 'idle' | 'speaking' | 'paused'): void {
    if (stateCallback) {
      stateCallback(state);
    }
  }
  
  function clearCurrent(): void {
    _currentUtterance = null;
    _currentResolve = null;
    _currentReject = null;
  }
  
  return {
    async speak(options: TTSOptions): Promise<void> {
      return new Promise((resolve, reject) => {
        const utterance = new SpeechSynthesisUtterance(options.text);
        
        if (options.lang) {
          utterance.lang = options.lang;
        }
        
        if (options.rate !== undefined) {
          utterance.rate = options.rate;
        }
        
        if (options.voiceId) {
          const voices = window.speechSynthesis.getVoices();
          const voice = voices.find((v) => v.name === options.voiceId || v.voiceURI === options.voiceId);
          if (voice) {
            utterance.voice = voice;
          }
        }
        
        _currentUtterance = utterance;
        _currentResolve = resolve;
        _currentReject = reject;
        
        utterance.onstart = () => {
          setState('speaking');
        };
        
        utterance.onend = () => {
          clearCurrent();
          setState('idle');
          resolve();
        };
        
        utterance.onerror = (event) => {
          clearCurrent();
          setState('idle');
          reject(new Error(`Speech synthesis error: ${event.error}`));
        };
        
        utterance.onpause = () => {
          setState('paused');
        };
        
        utterance.onresume = () => {
          setState('speaking');
        };
        
        window.speechSynthesis.speak(utterance);
      });
    },
    
    stop(): void {
      window.speechSynthesis.cancel();
      if (_currentReject) {
        _currentReject(new Error('Speech synthesis cancelled'));
      }
      clearCurrent();
      setState('idle');
    },
    
    async getVoices(): Promise<Array<{ id: string; name: string; lang: string }>> {
      // Wait for voices to load if needed
      return new Promise((resolve) => {
        const voices = window.speechSynthesis.getVoices();
        if (voices.length > 0) {
          resolve(voices.map((v) => ({
            id: v.voiceURI,
            name: v.name,
            lang: v.lang,
          })));
        } else {
          window.speechSynthesis.onvoiceschanged = () => {
            const loadedVoices = window.speechSynthesis.getVoices();
            resolve(loadedVoices.map((v) => ({
              id: v.voiceURI,
              name: v.name,
              lang: v.lang,
            })));
          };
        }
      });
    },
    
    onStateChange(callback: (state: 'idle' | 'speaking' | 'paused') => void): void {
      stateCallback = callback;
    },
  };
}