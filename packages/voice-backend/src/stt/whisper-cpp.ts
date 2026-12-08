import type { VoiceBackendConfig, STTResult } from '../types.js';
import type { WhisperContextParams, WhisperFullParams } from 'whisper-node';
import { Whisper } from 'whisper-node';
import Record from 'node-record-lpcm16';

export interface WhisperCppSTTOptions {
  config: VoiceBackendConfig['stt'];
  onResult: (result: STTResult) => void;
  onError: (error: Error) => void;
}

export class WhisperCppSTT {
  private whisper: Whisper | null = null;
  private recording: ReturnType<typeof Record> | null = null;
  private audioBuffer: Buffer[] = [];
  private isRecording = false;
  private options: WhisperCppSTTOptions;
  private modelLoaded = false;

  constructor(options: WhisperCppSTTOptions) {
    this.options = options;
  }

  async initialize(): Promise<void> {
    if (this.modelLoaded) return;
    
    const { model, modelPath, language } = this.options.config;
    
    // Download model if needed (whisper-node handles this)
    const ctxParams: WhisperContextParams = {
      model: modelPath ?? this.getModelPath(model),
      useGpu: false, // Set to true if CUDA available
      flashAttn: false,
    };
    
    this.whisper = new Whisper(ctxParams);
    this.modelLoaded = true;
    
    console.log(`[STT] Whisper model "${model}" loaded (${language})`);
  }

  private getModelPath(model: string): string {
    // whisper-node will download from HuggingFace if not found
    // Models: tiny, base, small, medium, large, tiny.en, base.en, etc.
    return model;
  }

  async start(): Promise<void> {
    if (this.isRecording) return;
    
    await this.initialize();
    
    const { sampleRate } = this.getAudioConfig();
    
    this.recording = Record({
      sampleRateHertz: sampleRate,
      threshold: 0,
      verbose: false,
      recordProgram: 'rec', // Uses 'rec' from sox
      silence: '2.0', // 2 seconds of silence to stop
    });

    this.audioBuffer = [];
    this.isRecording = true;
    
    const stream = this.recording.stream();
    
    stream.on('data', (chunk: Buffer) => {
      this.audioBuffer.push(chunk);
    });
    
    stream.on('error', (err: Error) => {
      this.options.onError(err);
    });
    
    stream.on('end', async () => {
      if (this.isRecording) {
        await this.processAudio();
      }
    });
    
    // Start recording
    this.recording.start();
  }

  private getAudioConfig() {
    return {
      sampleRate: 16000,
      channels: 1,
    };
  }

  async stop(): Promise<void> {
    if (!this.isRecording || !this.recording) return;
    
    this.isRecording = false;
    this.recording.stop();
    
    // Wait a bit for the stream to end
    await new Promise(resolve => setTimeout(resolve, 500));
  }

  private async processAudio(): Promise<void> {
    const whisper = this.whisper;
    if (!whisper || this.audioBuffer.length === 0) return;
    // whisper is guaranteed non-null here
    const whisperInstance = whisper;
    
    try {
      // Concatenate audio buffers
      const pcmData = Buffer.concat(this.audioBuffer);
      this.audioBuffer = [];
      
      // Convert to Float32Array (whisper-node expects Float32Array)
      const float32 = this.pcmToFloat32(pcmData);
      
      // Run Whisper inference
      const fullParams: WhisperFullParams = {
        language: this.options.config.language,
        translate: false,
        noContext: true,
        singleSegment: false,
        printProgress: false,
        printRealtime: false,
        printTimestamps: false,
      };
      
      await whisperInstance.full(float32, fullParams);
      
      // Get transcribed text
      const numSegments = whisperInstance.fullN_segments();
      let fullText = '';
      
      for (let i = 0; i < numSegments; i++) {
        const segmentText = whisperInstance.fullGetSegmentText(i);
        fullText += segmentText + ' ';
      }
      
      fullText = fullText.trim();
      
      if (fullText) {
        this.options.onResult({
          text: fullText,
          confidence: 0.9, // whisper.cpp doesn't provide per-segment confidence easily
          language: this.options.config.language,
          isFinal: true,
        });
      }
    } catch (error) {
      this.options.onError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private pcmToFloat32(buffer: Buffer): Float32Array {
    // Assuming 16-bit PCM at 16kHz mono
    const arrayBuffer = buffer.buffer;
    const byteOffset = buffer.byteOffset;
    const length = buffer.length / 2;
    const int16 = new Int16Array(arrayBuffer, byteOffset, length);
    const float32 = new Float32Array(int16.length);
    
    for (let i = 0; i < int16.length; i++) {
      const value = int16[i];
      if (value !== undefined) {
        float32[i] = value / 32768.0;
      }
    }
    
    return float32;
  }

  isActive(): boolean {
    return this.isRecording;
  }

  async cleanup(): Promise<void> {
    await this.stop();
    const whisper = this.whisper;
    if (whisper) {
      whisper.free();
      this.whisper = null;
      this.modelLoaded = false;
    }
  }
}

export function createWhisperCppSTT(options: WhisperCppSTTOptions): WhisperCppSTT {
  return new WhisperCppSTT(options);
}