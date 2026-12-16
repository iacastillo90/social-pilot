export type TranscribeFn = (pcm: Buffer, signal: AbortSignal) => Promise<string>;

/** Marcas que whisper.cpp escribe cuando no hay voz: "[BLANK_AUDIO]", "(música)", "*risas*". */
const NOISE = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g;

export function cleanTranscript(text: string): string {
  return text.replace(NOISE, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Transcribe una frase en trozos mientras la persona sigue hablando: en cada
 * pausa larga se manda a transcribir lo acumulado, así al terminar solo queda
 * el último trozo. Los trozos se transcriben en orden, de a uno.
 */
export class ChunkedTranscriber {
  private segment: Buffer[] = [];
  private segmentBytes = 0;
  private chain: Promise<void> = Promise.resolve();
  private readonly texts: string[] = [];
  private error: unknown;
  private chunks = 0;

  constructor(
    private readonly options: {
      transcribe: TranscribeFn;
      signal: AbortSignal;
      /** Tamaño mínimo de un trozo; 0 desactiva el corte (una sola transcripción al final). */
      minChunkBytes: number;
    },
  ) {}

  get bytes(): number {
    return this.segmentBytes;
  }

  append(chunk: Buffer): void {
    this.segment.push(chunk);
    this.segmentBytes += chunk.length;
  }

  /**
   * Pausa dentro de la frase: si el trozo es suficientemente largo, se
   * transcribe ya. Devuelve true si lo mandó a transcribir.
   */
  cut(): boolean {
    if (this.options.minChunkBytes <= 0 || this.segmentBytes < this.options.minChunkBytes) return false;
    this.flushSegment();
    return true;
  }

  /** Descarta lo acumulado desde el último corte (solo silencio: no vale una transcripción más). */
  dropSegment(): void {
    this.segment = [];
    this.segmentBytes = 0;
  }

  /** Fin de la frase: transcribe lo que falta y devuelve el texto completo. */
  async finish(): Promise<{ text: string; chunks: number }> {
    if (this.segmentBytes > 0) this.flushSegment();
    await this.chain;
    if (this.error) throw this.error;
    return { text: cleanTranscript(this.texts.join(' ')), chunks: this.chunks };
  }

  private flushSegment(): void {
    const pcm = Buffer.concat(this.segment);
    this.segment = [];
    this.segmentBytes = 0;
    const index = this.chunks;
    this.chunks += 1;
    this.chain = this.chain.then(async () => {
      if (this.error || this.options.signal.aborted) return;
      try {
        this.texts[index] = await this.options.transcribe(pcm, this.options.signal);
      } catch (error) {
        this.error = error;
      }
    });
  }
}
