import { SentenceSplitter, speakable } from './sentences.js';

export type SpeakFn = (
  text: string,
  options: { signal: AbortSignal; onChunk: (chunk: { pcm: Buffer; sampleRate: number }) => void },
) => Promise<void>;

export type SpeechQueueOptions = {
  speak: SpeakFn;
  signal: AbortSignal;
  /** Primer audio del turno: el cliente recibe `audio_start` con este sample rate. */
  onAudioStart: (sampleRate: number) => void;
  onChunk: (pcm: Buffer) => void;
  onError: (error: Error) => void;
};

/**
 * Habla la respuesta frase por frase mientras el modelo la escribe. Las frases
 * se sintetizan en orden, una por vez; si la síntesis falla, el resto del
 * turno sigue solo en texto.
 */
export class SpeechQueue {
  private readonly splitter = new SentenceSplitter();
  private chain: Promise<void> = Promise.resolve();
  private started = false;
  private failed = false;
  private sampleRate = 0;
  private pushedText = false;

  constructor(private readonly options: SpeechQueueOptions) {}

  get audioStarted(): boolean {
    return this.started;
  }

  /** Texto que va llegando del modelo. */
  push(delta: string): void {
    if (!delta) return;
    this.pushedText = true;
    for (const sentence of this.splitter.push(delta)) this.enqueue(sentence);
  }

  /**
   * Cierra la respuesta. Si el modelo no transmitió texto (respuesta sin
   * streaming), se habla `finalText` completo. Espera a que termine de hablar.
   */
  async finish(finalText: string): Promise<void> {
    if (!this.pushedText) this.push(finalText);
    for (const sentence of this.splitter.flush()) this.enqueue(sentence);
    await this.chain;
  }

  private enqueue(sentence: string): void {
    const text = speakable(sentence);
    if (!text) return;
    this.chain = this.chain.then(() => this.speakOne(text));
  }

  private async speakOne(text: string): Promise<void> {
    const { signal } = this.options;
    if (signal.aborted || this.failed) return;
    try {
      await this.options.speak(text, {
        signal,
        onChunk: ({ pcm, sampleRate }) => {
          if (signal.aborted) return;
          if (!this.started) {
            this.started = true;
            this.sampleRate = sampleRate;
            this.options.onAudioStart(sampleRate);
          }
          // Una voz no cambia de sample rate a mitad de turno; si pasara, ese audio no se puede mezclar.
          if (sampleRate === this.sampleRate) this.options.onChunk(pcm);
        },
      });
    } catch (error) {
      if (signal.aborted) return;
      this.failed = true;
      this.options.onError(error instanceof Error ? error : new Error(String(error)));
    }
  }
}
