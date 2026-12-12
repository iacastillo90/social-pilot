import type { STTService, STTResult, STTConfig } from '../types.js';

// Type for the Whisper pipeline from @xenova/transformers
interface WhisperPipeline {
  (input: Float32Array, options?: { chunk_length_s?: number; stride_length_s?: number }): Promise<Array<{ text: string }>>;
}

let whisperPipeline: WhisperPipeline | null = null;
let loadPromise: Promise<WhisperPipeline> | null = null;

async function loadWhisper(): Promise<WhisperPipeline> {
  if (whisperPipeline) return whisperPipeline;
  if (loadPromise) return loadPromise;
  
  loadPromise = (async () => {
    try {
      // Dynamic import to avoid bundling if not used
      const { pipeline } = await import('@xenova/transformers');
      
      const loadedPipeline = await pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny.en', {
        quantized: true,
        progress_callback: (progress: { status: string; progress: number }) => {
          if (progress.status === 'downloading') {
            console.log(`Downloading Whisper model: ${Math.round(progress.progress * 100)}%`);
          }
        },
      });
      
      // Wrap the pipeline to match our interface
      whisperPipeline = async (input: Float32Array, options?: { chunk_length_s?: number; stride_length_s?: number }) => {
        const result = await loadedPipeline(input, options);
        // Normalize result to array
        return Array.isArray(result) ? result : [result];
      };
      
      return whisperPipeline!;
    } finally {
      loadPromise = null;
    }
  })();
  
  return loadPromise;
}

function audioBlobToFloat32Array(blob: Blob): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const arrayBuffer = reader.result as ArrayBuffer;
        const audioContext = new (window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
        const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
        
        // Resample to 16kHz if needed
        const sampleRate = audioBuffer.sampleRate;
        const targetSampleRate = 16000;
        
        let channelData = audioBuffer.getChannelData(0); // Use first channel
        
        if (sampleRate !== targetSampleRate) {
          const ratio = sampleRate / targetSampleRate;
          const newLength = Math.round(channelData.length / ratio);
          const resampled = new Float32Array(newLength);
          
          for (let i = 0; i < newLength; i++) {
            const srcIndex = Math.floor(i * ratio);
            resampled[i] = channelData[srcIndex] ?? 0;
          }
          
          channelData = resampled;
        }
        
        resolve(channelData);
      } catch (error) {
        reject(error);
      }
    };
    reader.onerror = () => reject(new Error('Failed to read audio blob'));
    reader.readAsArrayBuffer(blob);
  });
}

export function createWhisperWasmSTT(): STTService {
  let mediaRecorder: MediaRecorder | null = null;
  let audioChunks: Blob[] = [];
  let resultCallback: ((result: STTResult) => void) | null = null;
  let errorCallback: ((error: { code: string; message: string }) => void) | null = null;
  let isRecording = false;
  
  async function processAudio(): Promise<void> {
    if (audioChunks.length === 0) return;
    
    try {
      const audioBlob = new Blob(audioChunks, { type: 'audio/webm' });
      audioChunks = [];
      
      const pcmData = await audioBlobToFloat32Array(audioBlob);
      
      const whisper = await loadWhisper();
      const results = await whisper(pcmData, {
        chunk_length_s: 30,
        stride_length_s: 5,
      });
      
      if (resultCallback && results.length > 0) {
        // Use the first result (most likely the full transcription)
        const text = results.map(r => r.text).join(' ');
        resultCallback({
          transcript: text,
          isFinal: true,
          confidence: 0.85, // Whisper doesn't provide confidence, using reasonable default
          engine: 'whisper-wasm',
        });
      }
    } catch (error) {
      if (errorCallback) {
        errorCallback({
          code: 'WHISPER_INFERENCE_ERROR',
          message: error instanceof Error ? error.message : 'Whisper inference failed',
        });
      }
    }
  }
  
  return {
    async start(_config: STTConfig): Promise<void> {
      if (isRecording) return;
      
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        
        mediaRecorder = new MediaRecorder(stream, {
          mimeType: 'audio/webm;codecs=opus',
        });
        
        mediaRecorder.ondataavailable = (event) => {
          if (event.data.size > 0) {
            audioChunks.push(event.data);
          }
        };
        
        mediaRecorder.onstop = async () => {
          await processAudio();
          stream.getTracks().forEach((track) => track.stop());
        };
        
        mediaRecorder.start(1000); // Collect chunks every second
        isRecording = true;
      } catch (error) {
        if (errorCallback) {
          errorCallback({
            code: 'MICROPHONE_ACCESS_ERROR',
            message: error instanceof Error ? error.message : 'Failed to access microphone',
          });
        }
        throw error;
      }
    },
    
    async stop(): Promise<void> {
      if (!isRecording || !mediaRecorder) return;
      
      mediaRecorder.stop();
      isRecording = false;
      mediaRecorder = null;
    },
    
    onResult(callback: (result: STTResult) => void): void {
      resultCallback = callback;
    },
    
    onError(callback: (error: { code: string; message: string }) => void): void {
      errorCallback = callback;
    },
  };
}