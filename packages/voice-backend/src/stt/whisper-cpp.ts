import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { VoiceBackendConfig, STTResult } from '../types.js';

export interface WhisperCppSTTOptions {
  config: VoiceBackendConfig['stt'];
  onResult?: (result: STTResult) => void;
  onError?: (error: Error) => void;
}

const DEFAULT_BINARY = 'whisper-cli';
const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * STT sobre el binario de whisper.cpp. A diferencia del binding nativo, el
 * servidor recibe PCM por WebSocket: escribimos un WAV temporal, transcribimos
 * con `whisper-cli` y leemos el JSON de salida. No hay grabación de micrófono.
 */
export class WhisperCppSTT {
  private options: WhisperCppSTTOptions;
  private ready = false;

  constructor(options: WhisperCppSTTOptions) {
    this.options = options;
  }

  async initialize(): Promise<void> {
    if (this.ready) return;

    await assertAccessible(this.binaryPath(), 'binario de whisper.cpp (WHISPER_CPP_BIN)');
    await assertAccessible(this.modelPath(), 'modelo de Whisper (WHISPER_MODEL_PATH)');
    this.ready = true;
  }

  private binaryPath(): string {
    return this.options.config.binaryPath ?? process.env.WHISPER_CPP_BIN ?? DEFAULT_BINARY;
  }

  private modelPath(): string {
    const modelPath = this.options.config.modelPath ?? process.env.WHISPER_MODEL_PATH;
    if (!modelPath) {
      throw new Error('Falta el modelo de Whisper: definí WHISPER_MODEL_PATH o stt.modelPath.');
    }
    return modelPath;
  }

  private languageCode(): string {
    const language = this.options.config.language;
    if (language.startsWith('es')) return 'es';
    if (language.startsWith('en')) return 'en';
    return language;
  }

  async transcribeBuffer(pcm: Buffer, sampleRate = 16000, signal?: AbortSignal): Promise<STTResult> {
    if (pcm.length === 0) {
      throw new Error('No hay audio para transcribir.');
    }

    await this.initialize();

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'social-pilot-whisper-'));
    try {
      const wavPath = path.join(dir, 'audio.wav');
      const outputBase = path.join(dir, 'transcript');
      await fs.writeFile(wavPath, pcmToWav(pcm, sampleRate));

      await runCommand(
        this.binaryPath(),
        [
          '-m', this.modelPath(),
          '-f', wavPath,
          '-l', this.languageCode(),
          '-oj',
          '-of', outputBase,
          '-np',
        ],
        this.options.config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        signal,
      );

      const raw = JSON.parse(await fs.readFile(`${outputBase}.json`, 'utf8')) as unknown;
      const result: STTResult = {
        text: parseWhisperJson(raw),
        confidence: 0.9,
        language: this.options.config.language,
        isFinal: true,
      };
      this.options.onResult?.(result);
      return result;
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  async start(): Promise<void> {
    throw new Error(
      'La grabación local no está disponible en el servidor: el audio llega por el WebSocket.',
    );
  }

  async stop(): Promise<void> {
    // No hay grabación que detener.
  }

  isActive(): boolean {
    return false;
  }

  async cleanup(): Promise<void> {
    this.ready = false;
  }
}

/** Cabecera WAV PCM 16-bit (mono por defecto) para el binario de whisper.cpp. */
export function pcmToWav(pcm: Buffer, sampleRate = 16000, channels = 1): Buffer {
  const bitsPerSample = 16;
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

/** Extrae el texto del JSON que genera `whisper-cli -oj`. */
export function parseWhisperJson(raw: unknown): string {
  const data = raw as { transcription?: Array<{ text?: unknown }> };
  if (!Array.isArray(data.transcription)) {
    throw new Error('Respuesta de whisper.cpp inválida: falta "transcription".');
  }

  return data.transcription
    .map((segment) => (typeof segment.text === 'string' ? segment.text.trim() : ''))
    .filter(Boolean)
    .join(' ')
    .trim();
}

async function assertAccessible(target: string, label: string): Promise<void> {
  try {
    await fs.access(target);
  } catch {
    throw new Error(`No se encontró el ${label}: ${target}`);
  }
}

function runCommand(command: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`whisper.cpp excedió el tiempo límite (${timeoutMs} ms).`));
    }, timeoutMs);
    // La persona volvió a hablar o se desconectó: no tiene sentido terminar esta transcripción.
    const onAbort = (): void => {
      clearTimeout(timer);
      child.kill('SIGKILL');
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('close', () => signal?.removeEventListener('abort', onAbort));

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`No se pudo ejecutar whisper.cpp (${command}): ${error.message}`));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`whisper.cpp falló (código ${code}): ${stderr.trim().slice(-500)}`));
      }
    });
  });
}

function abortError(): Error {
  const error = new Error('Transcripción cancelada');
  error.name = 'AbortError';
  return error;
}

export function createWhisperCppSTT(options: WhisperCppSTTOptions): WhisperCppSTT {
  return new WhisperCppSTT(options);
}
