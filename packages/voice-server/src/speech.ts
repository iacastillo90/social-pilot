import { PacedPlayback, systemClock, type Clock } from './playback.js';
import { SentenceSplitter, speakable, type SentenceSplitterOptions } from './sentences.js';

/**
 * Con más audio que esto por sonar no se empieza otra síntesis. Acota la
 * memoria de una respuesta larga y deja tiempo de sobra para sintetizar la
 * frase siguiente antes de que se acabe el audio.
 */
export const MAX_SPEECH_AHEAD_MS = 10_000;

export type SpeakFn = (
  text: string,
  options: { signal: AbortSignal; onChunk: (chunk: { pcm: Buffer; sampleRate: number }) => void },
) => Promise<void>;

export type SpeechQueueOptions = {
  speak: SpeakFn;
  /** Al abortarse, no sale ningún trozo más. */
  signal: AbortSignal;
  /** Primer audio del turno: el cliente recibe `audio_start` con este sample rate. */
  onAudioStart: (sampleRate: number) => void;
  onChunk: (pcm: Buffer) => void;
  /** Salió el último trozo (el equipo todavía puede estar reproduciendo). */
  onAudioEnd: () => void;
  onError: (error: Error) => void;
  /** Cómo se parte el texto; por defecto, frase por frase. */
  split?: SentenceSplitterOptions | undefined;
  leadMs?: number | undefined;
  clock?: Clock | undefined;
};

/**
 * Habla la respuesta frase por frase mientras el modelo la escribe. Las frases
 * se sintetizan en orden, una por vez, y el audio sale al ritmo en que suena;
 * si la síntesis falla, el resto del turno sigue solo en texto.
 */
export class SpeechQueue {
  private readonly splitter: SentenceSplitter;
  private readonly playback: PacedPlayback;
  private readonly clock: Clock;
  private chain: Promise<void> = Promise.resolve();
  private failed = false;
  private pushedText = false;
  private finishingAt: number | undefined;
  private paused = 0;

  constructor(private readonly options: SpeechQueueOptions) {
    this.splitter = new SentenceSplitter(options.split);
    this.clock = options.clock ?? systemClock;
    this.playback = new PacedPlayback({
      leadMs: options.leadMs,
      clock: this.clock,
      onStart: options.onAudioStart,
      onChunk: options.onChunk,
      onEnd: options.onAudioEnd,
    });
    if (options.signal.aborted) this.playback.stop();
    else options.signal.addEventListener('abort', () => this.playback.stop(), { once: true });
  }

  /** Tiempo que `finish` pasó esperando a que sonara lo anterior, sin sintetizar. */
  get pausedMs(): number {
    return this.paused;
  }

  /** Texto que va llegando del modelo. */
  push(delta: string): void {
    if (!delta) return;
    this.pushedText = true;
    for (const sentence of this.splitter.push(delta)) this.enqueue(sentence);
  }

  /**
   * Dice una frase suelta que no es parte de la respuesta (la de espera
   * mientras trabaja una herramienta): no cuenta como texto del modelo, así que
   * `finish` sigue hablando la respuesta completa si el modelo no la transmitió.
   */
  say(sentence: string): void {
    this.enqueue(sentence);
  }

  /**
   * Cierra la respuesta. Si el modelo no transmitió texto (respuesta sin
   * streaming), se habla `finalText` completo. Espera a que termine la
   * síntesis; para esperar a que termine de sonar está `played`.
   */
  async finish(finalText: string): Promise<void> {
    if (!this.pushedText) this.push(finalText);
    for (const sentence of this.splitter.flush()) this.enqueue(sentence);
    await this.close();
  }

  /** El turno falló a mitad: suena lo ya sintetizado y no se empieza ninguna frase más. */
  async abandon(): Promise<void> {
    this.failed = true;
    await this.close();
  }

  /** Espera a que el equipo termine de reproducir (o a que se corte el turno). */
  played(): Promise<void> {
    return this.playback.finished();
  }

  private async close(): Promise<void> {
    this.finishingAt ??= this.clock.now();
    await this.chain;
    this.playback.end();
  }

  private enqueue(sentence: string): void {
    const text = speakable(sentence);
    if (!text) return;
    this.chain = this.chain.then(() => this.speakOne(text));
  }

  private async speakOne(text: string): Promise<void> {
    const { signal } = this.options;
    const since = this.clock.now();
    await this.playback.waitBelow(MAX_SPEECH_AHEAD_MS);
    // Lo que se esperó mientras el modelo todavía escribía no demoró el turno.
    if (this.finishingAt !== undefined) this.paused += this.clock.now() - Math.max(since, this.finishingAt);
    if (signal.aborted || this.failed) return;
    try {
      await this.options.speak(text, {
        signal,
        onChunk: ({ pcm, sampleRate }) => this.playback.push(pcm, sampleRate),
      });
    } catch (error) {
      if (signal.aborted) return;
      this.failed = true;
      this.options.onError(error instanceof Error ? error : new Error(String(error)));
    } finally {
      this.playback.endSegment();
    }
  }
}
