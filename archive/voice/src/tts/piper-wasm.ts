import type { TTSService, TTSOptions } from '../types.js';

interface PiperModel {
  synthesize(text: string, options?: { speaker_id?: number; length_scale?: number; noise_scale?: number; noise_w?: number }): Promise<{ audio: Float32Array; sample_rate: number }>;
}

let piperModel: PiperModel | null = null;
let loadPromise: Promise<PiperModel> | null = null;

async function loadPiper(): Promise<PiperModel> {
  if (piperModel) return piperModel;
  if (loadPromise) return loadPromise;
  
  loadPromise = (async () => {
    try {
      // Dynamic import to avoid bundling if not used
      await import('onnxruntime-web');
      
      // In a real implementation, this would load the Piper model
      // For now, we'll create a mock that simulates the interface
      // The actual Piper WASM model would be loaded from a .onnx file
      
      // This is a placeholder - in reality you'd load:
      // const session = await ort.InferenceSession.create('/models/piper.onnx');
      // And implement the synthesize method using the session
      
      piperModel = {
        async synthesize(text: string, _options?: { speaker_id?: number; length_scale?: number; noise_scale?: number; noise_w?: number }) {
          // Simulate synthesis delay
          await new Promise((resolve) => setTimeout(resolve, 100));
          
          // Return silence audio buffer as placeholder
          const sampleRate = 22050;
          const duration = Math.max(0.5, text.length * 0.05); // Rough estimate
          const audio = new Float32Array(Math.floor(sampleRate * duration));
          
          return { audio, sample_rate: sampleRate };
        },
      };
      
      return piperModel;
    } finally {
      loadPromise = null;
    }
  })();
  
  return loadPromise;
}

function playAudioBuffer(audio: Float32Array, sampleRate: number): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const audioContext = new (window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)({ sampleRate });
      const buffer = audioContext.createBuffer(1, audio.length, sampleRate);
      // copyToChannel expects Float32Array<ArrayBuffer>, cast to satisfy type checker
      buffer.copyToChannel(audio as Float32Array<ArrayBuffer>, 0);
      
      const source = audioContext.createBufferSource();
      source.buffer = buffer;
      source.connect(audioContext.destination);
      
      source.onended = () => {
        audioContext.close().catch(() => {});
        resolve();
      };
      
      source.start(0);
    } catch (error) {
      reject(error);
    }
  });
}

export function createPiperWasmTTS(): TTSService {
  let stateCallback: ((state: 'idle' | 'speaking' | 'paused') => void) | null = null;
  let isSpeaking = false;
  
  function setState(state: 'idle' | 'speaking' | 'paused'): void {
    if (stateCallback) {
      stateCallback(state);
    }
  }
  
  return {
    async speak(options: TTSOptions): Promise<void> {
      if (isSpeaking) {
        throw new Error('Already speaking');
      }
      
      isSpeaking = true;
      setState('speaking');
      
      try {
        const piper = await loadPiper();
        const result = await piper.synthesize(options.text, {
          length_scale: options.rate ? 1 / options.rate : 1,
        });
        
        await playAudioBuffer(result.audio, result.sample_rate);
      } finally {
        isSpeaking = false;
        setState('idle');
      }
    },
    
    stop(): void {
      // Piper doesn't support easy interruption in this simple implementation
      // A full implementation would track the audio source and stop it
      isSpeaking = false;
      setState('idle');
    },
    
    async getVoices(): Promise<Array<{ id: string; name: string; lang: string }>> {
      // Piper typically has a single voice per model
      // In a real implementation, this would query available speakers from the model
      return [
        { id: 'piper-default', name: 'Piper (Default)', lang: 'en-US' },
      ];
    },
    
    onStateChange(callback: (state: 'idle' | 'speaking' | 'paused') => void): void {
      stateCallback = callback;
    },
  };
}