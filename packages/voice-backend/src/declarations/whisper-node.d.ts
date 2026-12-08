declare module 'whisper-node' {
  export interface WhisperContextParams {
    model: string;
    useGpu?: boolean;
    flashAttn?: boolean;
  }

  export interface WhisperFullParams {
    language?: string;
    translate?: boolean;
    noContext?: boolean;
    singleSegment?: boolean;
    printProgress?: boolean;
    printRealtime?: boolean;
    printTimestamps?: boolean;
  }

  export class Whisper {
    constructor(params: WhisperContextParams);
    full(samples: Float32Array, params: WhisperFullParams): Promise<void>;
    fullN_segments(): number;
    fullGetSegmentText(index: number): string;
    free(): void;
  }
}