import type { TTSAudioChunk, TTSResult } from '../types.js';

/**
 * Voz desde un servidor de síntesis aparte con la API de `/v1/audio/speech` (la que
 * ofrece Kokoro-FastAPI, Apache-2.0, y otros). Pide PCM de 16 bits mono y lo pasa en
 * trozos a medida que llega. El servidor y sus voces viven fuera de este repo: cada
 * voz tiene su propia licencia y hay que revisarla antes de usarla.
 */
export type SpeechServerTTSOptions = {
  /** Base del servidor, por ejemplo http://kokoro:8880 (sin /v1). */
  url: string;
  /** Voz del servidor, por ejemplo `ef_dora` en Kokoro. */
  voice: string;
  model?: string | undefined;
  /** Frecuencia del PCM que devuelve el servidor (Kokoro: 24000). */
  sampleRate?: number | undefined;
  apiKey?: string | undefined;
  /** Tope de una síntesis (default 60 s). */
  timeoutMs?: number | undefined;
  fetch?: typeof fetch | undefined;
};

export type SpeechServerSpeakOptions = { rate?: number; signal?: AbortSignal; onChunk?: (chunk: TTSAudioChunk) => void };

const MAX_INPUT_CHARS = 4000;

function abortError(): Error {
  const error = new Error('Síntesis de voz cancelada');
  error.name = 'AbortError';
  return error;
}

export class SpeechServerTTS {
  private readonly endpoint: string;
  private readonly sampleRate: number;

  constructor(private readonly options: SpeechServerTTSOptions) {
    this.endpoint = `${options.url.replace(/\/+$/, '')}/v1/audio/speech`;
    this.sampleRate = options.sampleRate ?? 24_000;
  }

  async speak(text: string, options: SpeechServerSpeakOptions = {}): Promise<TTSResult> {
    const input = text.trim().slice(0, MAX_INPUT_CHARS);
    if (!input) return { sampleRate: this.sampleRate, bytes: 0, duration: 0 };
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 60_000);
    try {
      if (options.signal?.aborted) throw abortError();
      let response: Response;
      try {
        response = await (this.options.fetch ?? fetch)(this.endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(this.options.apiKey ? { Authorization: `Bearer ${this.options.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: this.options.model ?? 'kokoro',
            input,
            voice: this.options.voice,
            response_format: 'pcm',
            stream: true,
            ...(options.rate !== undefined ? { speed: options.rate } : {}),
          }),
          signal: controller.signal,
        });
      } catch {
        if (options.signal?.aborted) throw abortError();
        throw new Error('No pude hablar con el servidor de voz (TTS_URL).');
      }
      if (!response.ok || !response.body) throw new Error(`El servidor de voz respondió ${response.status}.`);
      let bytes = 0;
      let carry: Buffer | null = null;
      for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
        let chunk = Buffer.from(part);
        if (carry) {
          chunk = Buffer.concat([carry, chunk]);
          carry = null;
        }
        // Muestras de 2 bytes: un byte suelto espera al trozo siguiente.
        if (chunk.length % 2) {
          carry = chunk.subarray(chunk.length - 1);
          chunk = chunk.subarray(0, chunk.length - 1);
        }
        if (chunk.length === 0) continue;
        bytes += chunk.length;
        options.onChunk?.({ pcm: chunk, sampleRate: this.sampleRate });
      }
      return { sampleRate: this.sampleRate, bytes, duration: bytes / (this.sampleRate * 2) };
    } catch (error) {
      if (options.signal?.aborted) throw abortError();
      if (controller.signal.aborted) throw new Error('El servidor de voz tardó demasiado.');
      throw error;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  async cleanup(): Promise<void> {}
}

/**
 * TTS_ENGINE=speech-server con TTS_URL y TTS_VOICE (y TTS_MODEL, TTS_SAMPLE_RATE,
 * TTS_API_KEY). Sin TTS_ENGINE sigue Piper. `error` si está a medias.
 */
export function speechServerFromEnv(env: NodeJS.ProcessEnv = process.env): SpeechServerTTSOptions | { error: string } | undefined {
  if ((env.TTS_ENGINE ?? '').trim().toLowerCase() !== 'speech-server') return undefined;
  const url = env.TTS_URL?.trim();
  const voice = env.TTS_VOICE?.trim();
  if (!url || !voice) return { error: 'TTS_ENGINE=speech-server necesita TTS_URL y TTS_VOICE.' };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { error: 'TTS_URL no es una URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { error: 'TTS_URL tiene que ser http o https.' };
  if (parsed.username || parsed.password) return { error: 'TTS_URL no lleva usuario ni contraseña: usá TTS_API_KEY.' };
  const rate = Number(env.TTS_SAMPLE_RATE ?? 24_000);
  if (!Number.isInteger(rate) || rate < 8000 || rate > 48_000) return { error: 'TTS_SAMPLE_RATE va de 8000 a 48000.' };
  return {
    url: parsed.toString(),
    voice,
    sampleRate: rate,
    ...(env.TTS_MODEL?.trim() ? { model: env.TTS_MODEL.trim() } : {}),
    ...(env.TTS_API_KEY?.trim() ? { apiKey: env.TTS_API_KEY.trim() } : {}),
  };
}
