declare module 'node-record-lpcm16' {
  interface RecordOptions {
    sampleRateHertz?: number;
    threshold?: number;
    verbose?: boolean;
    recordProgram?: string;
    silence?: string;
    deviceId?: string;
  }

  interface RecordInstance {
    stream(): NodeJS.ReadableStream;
    start(): void;
    stop(): void;
  }

  function Record(options?: RecordOptions): RecordInstance;
  export = Record;
}