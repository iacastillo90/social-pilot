import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { Logger } from '@social-pilot/core';

import type { TTSAudioChunk, TTSResult, VoiceBackendConfig } from '../types.js';
import { phonemizeSpanish } from './spanish-phonemes.js';

type TtsConfig = VoiceBackendConfig['tts'];

/**
 * Voces en español de Kokoro v1.0 y su número de hablante en `voices.bin` del release
 * `tts-models` de sherpa-onnx (`kokoro-multi-lang-v1_0` y `kokoro-int8-multi-lang-v1_0`;
 * los números salen de `speaker2id` en los metadatos del modelo). Apache-2.0, como el modelo.
 */
export const KOKORO_SPANISH_VOICES = { ef_dora: 28, em_alex: 29, em_santa: 53 } as const;
export type KokoroSpanishVoice = keyof typeof KOKORO_SPANISH_VOICES;
export const KOKORO_VOICE_NAMES = Object.keys(KOKORO_SPANISH_VOICES) as KokoroSpanishVoice[];
export const DEFAULT_KOKORO_VOICE: KokoroSpanishVoice = 'ef_dora';

/** Lo poco que se usa de `OfflineTts` de sherpa-onnx-node. */
export interface OfflineTtsLike {
  readonly numSpeakers: number;
  readonly sampleRate: number;
  generateAsync(request: {
    text: string;
    sid: number;
    speed: number;
    generationConfig: { sid: number; speed: number; phonemeCodepoints: number[][] };
    /** Recibe el audio por partes; devolver 0 corta la síntesis. */
    onProgress?: (info: { samples: Float32Array; progress: number }) => number;
  }): Promise<{ samples: Float32Array; sampleRate: number }>;
}

export interface KokoroModelFiles {
  model: string;
  voices: string;
  tokens: string;
  /** sherpa-onnx pide un léxico aunque el español vaya con fonemas ya hechos. */
  lexicon: string;
}

/** Construye el sintetizador. El de verdad carga sherpa-onnx-node; las pruebas pasan uno falso. */
export type KokoroLoader = (files: KokoroModelFiles, numThreads: number) => Promise<OfflineTtsLike>;

export interface SherpaKokoroTTSOptions {
  config: TtsConfig;
  logger?: Logger;
  loadTts?: KokoroLoader;
}

export interface KokoroSpeakOptions {
  rate?: number;
  signal?: AbortSignal;
  onChunk?: (chunk: TTSAudioChunk) => void;
}

const DEFAULT_THREADS = 2;
const MAX_INPUT_CHARS = 4000;
const PACKAGE = 'sherpa-onnx-node';

function abortError(): Error {
  const error = new Error('Síntesis de voz cancelada');
  error.name = 'AbortError';
  return error;
}

/**
 * Busca en la carpeta `model*.onnx`, `voices.bin`, `tokens.txt` y un `lexicon*.txt`. Falla
 * nombrando lo que falta. Si están los dos modelos prefiere `model.onnx` (fp32): en una CPU x86
 * de 4 núcleos fue unas 2,4 veces más rápido que `model.int8.onnx` (ver docs/REUTILIZACION.md).
 */
export async function findKokoroFiles(dir: string): Promise<KokoroModelFiles> {
  let entries: string[];
  try {
    entries = (await fs.readdir(dir)).sort();
  } catch {
    throw new Error(`No se encontró la carpeta del modelo Kokoro (TTS_MODEL_DIR): ${dir}`);
  }
  const models = entries.filter((name) => name.startsWith('model') && name.endsWith('.onnx'));
  const files = {
    model: models.find((name) => name === 'model.onnx') ?? models[0],
    voices: entries.includes('voices.bin') ? 'voices.bin' : undefined,
    tokens: entries.includes('tokens.txt') ? 'tokens.txt' : undefined,
    lexicon: entries.find((name) => name.startsWith('lexicon') && name.endsWith('.txt')),
  };
  const missing = Object.entries(files)
    .filter(([, name]) => !name)
    .map(([key]) => ({ model: 'model*.onnx', voices: 'voices.bin', tokens: 'tokens.txt', lexicon: 'lexicon*.txt' })[key]);
  if (missing.length > 0) throw new Error(`Al modelo Kokoro en ${dir} le falta: ${missing.join(', ')}.`);
  return {
    model: path.join(dir, files.model as string),
    voices: path.join(dir, files.voices as string),
    tokens: path.join(dir, files.tokens as string),
    lexicon: path.join(dir, files.lexicon as string),
  };
}

interface SherpaTtsModule {
  OfflineTts: { createAsync(config: unknown): Promise<OfflineTtsLike> };
}

/** Importa sherpa-onnx-node solo con TTS_ENGINE=kokoro: quien usa Piper no lo necesita. */
async function importSherpaTts(): Promise<SherpaTtsModule> {
  let mod: Partial<SherpaTtsModule> & { default?: Partial<SherpaTtsModule> };
  try {
    // Nombre en variable: es una dependencia opcional y sin tipos propios.
    const name: string = PACKAGE;
    mod = (await import(name)) as typeof mod;
  } catch (error) {
    throw new Error(`Falta el paquete opcional ${PACKAGE} (TTS_ENGINE=kokoro): ${(error as Error).message}`);
  }
  const OfflineTts = mod.OfflineTts ?? mod.default?.OfflineTts;
  if (!OfflineTts) throw new Error(`${PACKAGE} no trae OfflineTts.`);
  return { OfflineTts };
}

/** Kokoro de sherpa-onnx con los archivos de la carpeta. */
export const loadSherpaKokoro: KokoroLoader = async (files, numThreads) => {
  const sherpa = await importSherpaTts();
  return sherpa.OfflineTts.createAsync({
    model: {
      kokoro: { model: files.model, voices: files.voices, tokens: files.tokens, lexicon: files.lexicon },
      numThreads,
      provider: 'cpu',
      debug: 0,
    },
    maxNumSentences: 1,
  });
};

/** Muestras float en [-1, 1] a PCM 16-bit little-endian, recortando lo que se pase. */
export function float32ToPcm16(samples: Float32Array): Buffer {
  const pcm = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i] ?? 0));
    pcm.writeInt16LE(Math.round(value < 0 ? value * 32768 : value * 32767), i * 2);
  }
  return pcm;
}

/** Número de hablante de una voz en español de Kokoro, o error con las voces posibles. */
export function kokoroSpeakerId(voice: string): number {
  const sid = (KOKORO_SPANISH_VOICES as Record<string, number>)[voice];
  if (sid === undefined) {
    throw new Error(`Voz de Kokoro desconocida: "${voice}". Voces en español: ${KOKORO_VOICE_NAMES.join(', ')}.`);
  }
  return sid;
}

/**
 * Voz con Kokoro v1.0 (hexgrad/Kokoro-82M, Apache-2.0) sobre sherpa-onnx, dentro del proceso: el
 * modelo se carga una vez. El texto se pasa a fonemas con reglas del español (sherpa-onnx 2.x ya no
 * trae espeak-ng) y el audio sale por oración, así la primera suena antes de que termine el resto.
 * Las síntesis van de a una; una cancelada corta en la próxima oración.
 */
export class SherpaKokoroTTS {
  private readonly config: TtsConfig;
  private readonly logger: Logger | undefined;
  private readonly loadTts: KokoroLoader;
  private tts: Promise<OfflineTtsLike> | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private active = 0;

  constructor(options: SherpaKokoroTTSOptions) {
    this.config = options.config;
    this.logger = options.logger;
    this.loadTts = options.loadTts ?? loadSherpaKokoro;
  }

  /** Carga el modelo antes de la primera respuesta. Si falla, la próxima vuelve a intentarlo. */
  async initialize(): Promise<void> {
    await this.ready();
  }

  private ready(): Promise<OfflineTtsLike> {
    if (!this.tts) {
      const loading = (async () => {
        const dir = this.config.modelDir;
        if (!dir) throw new Error('TTS_ENGINE=kokoro necesita TTS_MODEL_DIR con la carpeta del modelo.');
        const sid = kokoroSpeakerId(this.config.kokoroVoice ?? DEFAULT_KOKORO_VOICE);
        const files = await findKokoroFiles(dir);
        const startedAt = Date.now();
        const tts = await this.loadTts(files, this.config.numThreads ?? DEFAULT_THREADS);
        if (sid >= tts.numSpeakers) {
          throw new Error(`El modelo de ${dir} tiene ${tts.numSpeakers} voces: no es Kokoro v1.0 multilingüe.`);
        }
        this.logger?.info('Modelo Kokoro cargado', { ms: Date.now() - startedAt, sampleRate: tts.sampleRate });
        return tts;
      })();
      this.tts = loading;
      loading.catch((error: unknown) => {
        if (this.tts === loading) this.tts = null;
        this.logger?.error('No se pudo cargar Kokoro', { error: (error as Error).message });
      });
    }
    return this.tts;
  }

  async speak(text: string, options: KokoroSpeakOptions = {}): Promise<TTSResult> {
    const { signal, onChunk } = options;
    if (signal?.aborted) throw abortError();
    const sentences = phonemizeSpanish(text.trim().slice(0, MAX_INPUT_CHARS));
    if (sentences.length === 0) throw new Error('No hay texto para sintetizar.');
    const speed = options.rate ?? this.config.rate ?? 1;
    // Kokoro tiene el símbolo africado ʧ en vez de la secuencia tʃ.
    const codepoints = sentences.map((sentence) =>
      Array.from(sentence.replace(/tʃ/g, 'ʧ'), (char) => char.codePointAt(0) as number),
    );

    const job = this.tail.then(async () => {
      if (signal?.aborted) throw abortError();
      const tts = await this.ready();
      if (signal?.aborted) throw abortError();
      const sid = kokoroSpeakerId(this.config.kokoroVoice ?? DEFAULT_KOKORO_VOICE);
      let bytes = 0;
      this.active++;
      try {
        await tts.generateAsync({
          text: '',
          sid,
          speed,
          generationConfig: { sid, speed, phonemeCodepoints: codepoints },
          onProgress: ({ samples }) => {
            if (signal?.aborted) return 0;
            if (samples.length > 0) {
              const pcm = float32ToPcm16(samples);
              bytes += pcm.length;
              onChunk?.({ pcm, sampleRate: tts.sampleRate });
            }
            return 1;
          },
        });
      } finally {
        this.active--;
      }
      if (signal?.aborted) throw abortError();
      return { sampleRate: tts.sampleRate, bytes, duration: bytes / (tts.sampleRate * 2) };
    });
    // La cola sigue aunque esta síntesis falle o se cancele.
    this.tail = job.catch(() => undefined);
    return job;
  }

  isActive(): boolean {
    return this.active > 0;
  }

  async cleanup(): Promise<void> {
    // sherpa-onnx libera el sintetizador con el recolector de basura.
    this.tts = null;
  }
}
