import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { Logger } from '@social-pilot/core';

import type { STTResult, VoiceBackendConfig } from '../types.js';
import { abortError, DEFAULT_TIMEOUT_MS } from './common.js';

type SttConfig = VoiceBackendConfig['stt'];

/** Lo poco que se usa de un reconocedor offline de sherpa-onnx-node. */
export interface OfflineStreamLike {
  acceptWaveform(wave: { samples: Float32Array; sampleRate: number }): void;
}
export interface OfflineRecognizerLike {
  createStream(): OfflineStreamLike;
  decodeAsync(stream: OfflineStreamLike): Promise<{ text?: unknown }>;
}

/** Archivos del modelo NeMo transducer (Parakeet TDT) dentro de su carpeta. */
export interface ParakeetModelFiles {
  encoder: string;
  decoder: string;
  joiner: string;
  tokens: string;
}

/** Construye el reconocedor desde la carpeta del modelo. El de verdad carga sherpa-onnx-node; las pruebas pasan uno simulado. */
export type RecognizerLoader = (modelDir: string, numThreads: number) => Promise<OfflineRecognizerLike>;

export interface SherpaParakeetSTTOptions {
  config: SttConfig;
  logger?: Logger;
  loadRecognizer?: RecognizerLoader;
}

const DEFAULT_THREADS = 2;
const PACKAGE = 'sherpa-onnx-node';

/**
 * Busca `encoder*.onnx`, `decoder*.onnx`, `joiner*.onnx` y `tokens.txt`. Si hay varias variantes
 * (por ejemplo fp32 e int8), prefiere la int8, que es la que se publica para CPU.
 */
export async function findParakeetFiles(dir: string): Promise<ParakeetModelFiles> {
  let entries: string[];
  try {
    entries = (await fs.readdir(dir)).sort();
  } catch {
    throw new Error(`No se encontró la carpeta del modelo Parakeet (STT_MODEL_DIR): ${dir}`);
  }
  const pick = (part: string): string | undefined => {
    const found = entries.filter((name) => name.startsWith(part) && name.endsWith('.onnx'));
    return found.find((name) => name.includes('int8')) ?? found[0];
  };
  const files = {
    encoder: pick('encoder'),
    decoder: pick('decoder'),
    joiner: pick('joiner'),
    tokens: entries.includes('tokens.txt') ? 'tokens.txt' : undefined,
  };
  const missing = Object.entries(files)
    .filter(([, name]) => !name)
    .map(([key]) => (key === 'tokens' ? 'tokens.txt' : `${key}*.onnx`));
  if (missing.length > 0) {
    throw new Error(`Al modelo Parakeet en ${dir} le falta: ${missing.join(', ')}.`);
  }
  return {
    encoder: path.join(dir, files.encoder as string),
    decoder: path.join(dir, files.decoder as string),
    joiner: path.join(dir, files.joiner as string),
    tokens: path.join(dir, files.tokens as string),
  };
}

export interface SherpaModule {
  OfflineRecognizer: { createAsync(config: unknown): Promise<OfflineRecognizerLike> };
}

/** Importa sherpa-onnx-node solo cuando se elige un motor que lo usa: quien usa Whisper no lo necesita. */
export async function importSherpa(): Promise<SherpaModule> {
  let mod: Partial<SherpaModule> & { default?: Partial<SherpaModule> };
  try {
    // Nombre en variable: es una dependencia opcional y sin tipos propios.
    const name: string = PACKAGE;
    mod = (await import(name)) as typeof mod;
  } catch (error) {
    throw new Error(`Falta el paquete opcional ${PACKAGE} (STT_ENGINE=parakeet): ${(error as Error).message}`);
  }
  const OfflineRecognizer = mod.OfflineRecognizer ?? mod.default?.OfflineRecognizer;
  if (!OfflineRecognizer) throw new Error(`${PACKAGE} no trae OfflineRecognizer.`);
  return { OfflineRecognizer };
}

/** Reconocedor NeMo transducer (Parakeet TDT) de sherpa-onnx, con los archivos de la carpeta. */
export const loadSherpaRecognizer: RecognizerLoader = async (modelDir, numThreads) => {
  const files = await findParakeetFiles(modelDir);
  const sherpa = await importSherpa();
  return sherpa.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
      tokens: files.tokens,
      modelType: 'nemo_transducer',
      numThreads,
      provider: 'cpu',
      debug: 0,
    },
    decodingMethod: 'greedy_search',
  });
};

/** PCM 16-bit little-endian a muestras float en [-1, 1). */
export function pcm16ToFloat32(pcm: Buffer): Float32Array {
  const samples = new Float32Array(Math.floor(pcm.length / 2));
  for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
  return samples;
}

/**
 * STT con Parakeet TDT 0.6b v3 (NVIDIA, CC-BY-4.0) sobre sherpa-onnx, dentro del mismo proceso:
 * el modelo se carga una vez. Las frases se decodifican de a una; una que espera en la cola se
 * puede cancelar. Una decodificación ya empezada no se puede cortar: se descarta su resultado.
 */
export class SherpaParakeetSTT {
  private readonly config: SttConfig;
  private readonly logger: Logger | undefined;
  private readonly loadRecognizer: RecognizerLoader;
  private recognizer: Promise<OfflineRecognizerLike> | null = null;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(options: SherpaParakeetSTTOptions) {
    this.config = options.config;
    this.logger = options.logger;
    this.loadRecognizer = options.loadRecognizer ?? loadSherpaRecognizer;
  }

  /** Carga el modelo antes de la primera frase. Si falla, la próxima frase vuelve a intentarlo. */
  async initialize(): Promise<void> {
    await this.ready();
  }

  private ready(): Promise<OfflineRecognizerLike> {
    if (!this.recognizer) {
      const dir = this.config.parakeetDir || process.env.STT_MODEL_DIR;
      const loading = (async () => {
        if (!dir) throw new Error('STT_ENGINE=parakeet necesita STT_MODEL_DIR con la carpeta del modelo.');
        const startedAt = Date.now();
        const recognizer = await this.loadRecognizer(dir, this.config.numThreads ?? DEFAULT_THREADS);
        this.logger?.info('Modelo Parakeet cargado', { ms: Date.now() - startedAt });
        return recognizer;
      })();
      this.recognizer = loading;
      loading.catch((error: unknown) => {
        if (this.recognizer === loading) this.recognizer = null;
        this.logger?.error('No se pudo cargar Parakeet', { error: (error as Error).message });
      });
    }
    return this.recognizer;
  }

  async transcribeBuffer(pcm: Buffer, sampleRate = 16000, signal?: AbortSignal): Promise<STTResult> {
    if (pcm.length < 2) throw new Error('No hay audio para transcribir.');
    if (signal?.aborted) throw abortError();

    const timeoutMs = this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const job = this.tail.then(async () => {
      if (signal?.aborted) throw abortError();
      const recognizer = await this.ready();
      if (signal?.aborted) throw abortError();
      const stream = recognizer.createStream();
      stream.acceptWaveform({ samples: pcm16ToFloat32(pcm), sampleRate });
      const result = await recognizer.decodeAsync(stream);
      return typeof result.text === 'string' ? result.text.trim() : '';
    });
    // La cola sigue aunque esta frase falle o se cancele.
    this.tail = job.catch(() => undefined);

    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const text = await Promise.race([
        job,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Parakeet excedió el tiempo límite (${timeoutMs} ms).`)), timeoutMs);
          onAbort = () => reject(abortError());
          signal?.addEventListener('abort', onAbort, { once: true });
        }),
      ]);
      return { text, confidence: 0.9, language: this.config.language, isFinal: true };
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  }

  async cleanup(): Promise<void> {
    // sherpa-onnx libera el reconocedor con el recolector de basura.
    this.recognizer = null;
  }
}
