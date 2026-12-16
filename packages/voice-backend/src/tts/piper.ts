import type { VoiceBackendConfig, TTSAudioChunk, TTSResult } from '../types.js';
import { spawn, type ChildProcess } from 'child_process';
import { promises as fs } from 'fs';
import { join } from 'path';

export interface PiperTTSOptions {
  config: VoiceBackendConfig['tts'];
  onError: (error: Error) => void;
}

export interface PiperSpeakOptions {
  rate?: number;
  signal?: AbortSignal;
  onChunk?: (chunk: TTSAudioChunk) => void;
}

const DEFAULT_SAMPLE_RATE = 22050;

function abortError(): Error {
  const error = new Error('Síntesis de voz cancelada');
  error.name = 'AbortError';
  return error;
}

export class PiperTTS {
  private options: PiperTTSOptions;
  private piperPath: string;
  private modelsDir: string;
  private currentProcess: ChildProcess | null = null;
  private isSpeaking = false;
  private cachedSampleRate: number | null = null;

  constructor(options: PiperTTSOptions) {
    this.options = options;
    this.piperPath = options.config.piperPath ?? 'piper';
    this.modelsDir = options.config.modelsDir ?? join(process.cwd(), 'models', 'piper');
  }

  async speak(text: string, options: PiperSpeakOptions = {}): Promise<TTSResult> {
    this.stop();

    const { voice } = this.options.config;
    const modelPath = join(this.modelsDir, `${voice}.onnx`);
    const configPath = join(this.modelsDir, `${voice}.onnx.json`);

    try {
      await fs.access(modelPath);
      await fs.access(configPath);
    } catch {
      throw new Error(
        `Modelo de Piper no encontrado: ${modelPath}. Configurá PIPER_MODELS_DIR y PIPER_VOICE.`,
      );
    }

    const sampleRate = await this.resolveSampleRate(configPath);
    const args = ['-m', modelPath, '-c', configPath, '--output_raw', '-q'];
    if (options.rate !== undefined) {
      args.push('--length_scale', String(1 / options.rate));
    }

    const { signal, onChunk } = options;

    return new Promise<TTSResult>((resolve, reject) => {
      let settled = false;
      let stderr = '';
      let bytes = 0;

      const proc = spawn(this.piperPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      this.currentProcess = proc;
      this.isSpeaking = true;

      let onAbort: () => void = () => {};

      const cleanup = (): void => {
        signal?.removeEventListener('abort', onAbort);
        if (this.currentProcess === proc) {
          this.currentProcess = null;
          this.isSpeaking = false;
        }
      };

      const finish = (action: () => void): void => {
        if (settled) return;
        settled = true;
        cleanup();
        action();
      };

      onAbort = (): void => {
        proc.kill('SIGTERM');
        finish(() => reject(abortError()));
      };

      if (signal?.aborted) {
        proc.kill('SIGTERM');
        finish(() => reject(abortError()));
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });

      proc.stdout?.on('data', (data: Buffer) => {
        if (settled) return;
        bytes += data.length;
        onChunk?.({ pcm: data, sampleRate });
      });

      proc.stderr?.on('data', (data: Buffer) => {
        stderr += data.toString();
      });

      proc.on('error', (error) => {
        const message = (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? `No se encontró el binario de Piper (${this.piperPath}). Configurá PIPER_BIN.`
          : error.message;
        finish(() => reject(new Error(message)));
      });

      proc.on('close', (code) => {
        if (signal?.aborted) {
          finish(() => reject(abortError()));
          return;
        }
        if (code === 0) {
          finish(() => resolve({
            sampleRate,
            bytes,
            duration: bytes / (sampleRate * 2),
          }));
          return;
        }
        finish(() => reject(new Error(`Piper falló con código ${code}: ${stderr.trim()}`)));
      });

      proc.stdin?.write(text);
      proc.stdin?.end();
    });
  }

  private async resolveSampleRate(configPath: string): Promise<number> {
    if (this.cachedSampleRate !== null) return this.cachedSampleRate;
    try {
      const raw = await fs.readFile(configPath, 'utf8');
      const parsed = JSON.parse(raw) as { audio?: { sample_rate?: number } };
      const rate = parsed.audio?.sample_rate;
      if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
        this.cachedSampleRate = rate;
      }
    } catch {
      // Si el JSON no se puede leer, se usa el sample rate por defecto de Piper.
    }
    return this.cachedSampleRate ?? DEFAULT_SAMPLE_RATE;
  }

  stop(): void {
    if (this.currentProcess) {
      this.currentProcess.kill('SIGTERM');
      this.currentProcess = null;
    }
    this.isSpeaking = false;
  }

  isActive(): boolean {
    return this.isSpeaking;
  }

  async getVoices(): Promise<Array<{ id: string; name: string; lang: string }>> {
    try {
      const files = await fs.readdir(this.modelsDir);
      return files
        .filter((f) => f.endsWith('.onnx'))
        .map((f) => ({
          id: f.replace('.onnx', ''),
          name: f.replace('.onnx', ''),
          lang: f.startsWith('es_') ? 'es-ES' : f.startsWith('en_') ? 'en-US' : 'unknown',
        }));
    } catch {
      return [];
    }
  }

  async cleanup(): Promise<void> {
    this.stop();
  }
}

export function createPiperTTS(options: PiperTTSOptions): PiperTTS {
  return new PiperTTS(options);
}
