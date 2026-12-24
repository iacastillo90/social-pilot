/**
 * Envío de audio al ritmo en que el equipo lo reproduce. El TTS genera más
 * rápido de lo que suena: si se manda todo junto, el servidor ya no sabe si el
 * equipo sigue hablando y no puede cortarlo.
 *
 * La idea (una posición de reproducción virtual que se reajusta después de una
 * pausa) viene de `core/utils/audioRateController.py` de xiaozhi-esp32-server
 * (https://github.com/xinnan-tech/xiaozhi-esp32-server, licencia MIT, commit
 * 2e74b7c726fafd77e430232c0497557f04a4e373). Esta es una implementación propia.
 */

/** Reloj y temporizadores, para que las pruebas controlen el tiempo. En milisegundos. */
export type Clock = {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
};

export const systemClock: Clock = {
  now: () => performance.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/** Audio que el equipo tiene por adelantado, si no se configura otro valor. */
export const DEFAULT_PLAYBACK_LEAD_MS = 400;
/** Duración máxima de cada mensaje binario. */
export const MAX_CHUNK_MS = 100;
/** Margen después del fin estimado: el equipo empieza a sonar un poco después de recibir. */
export const PLAYBACK_TAIL_MS = 200;

export type PacedPlaybackOptions = {
  /** Adelanto máximo; se puede pasar como mucho en un trozo. */
  leadMs?: number | undefined;
  clock?: Clock | undefined;
  /** Justo antes del primer trozo. */
  onStart: (sampleRate: number) => void;
  onChunk: (pcm: Buffer) => void;
  /** Justo después del último trozo, si hubo alguno. */
  onEnd: () => void;
};

/** Reproducción de un turno: PCM16 mono con un solo sample rate. */
export class PacedPlayback {
  private readonly leadMs: number;
  private readonly clock: Clock;
  private sampleRate = 0;
  private queue: Buffer[] = [];
  private queuedBytes = 0;
  /** Medio sample que quedó del último trozo del TTS. */
  private looseByte: Buffer | undefined;
  /** Momento en que el equipo se queda sin audio con lo que ya se le mandó. */
  private playsUntil = 0;
  private started = false;
  private ending = false;
  private endSent = false;
  private stopped = false;
  private timer: unknown;
  private waiters: Array<{ belowMs: number; resolve: () => void }> = [];

  constructor(private readonly options: PacedPlaybackOptions) {
    this.leadMs = options.leadMs ?? DEFAULT_PLAYBACK_LEAD_MS;
    this.clock = options.clock ?? systemClock;
  }

  push(pcm: Buffer, sampleRate: number): void {
    if (this.stopped || this.ending) return;
    this.sampleRate ||= sampleRate;
    // Una voz no cambia de sample rate a mitad de turno; si pasara, ese audio no se puede mezclar.
    if (sampleRate !== this.sampleRate) return;
    const data = this.looseByte ? Buffer.concat([this.looseByte, pcm]) : pcm;
    const whole = data.length - (data.length % 2);
    this.looseByte = whole < data.length ? Buffer.from(data.subarray(whole)) : undefined;
    if (whole === 0) return;
    this.queue.push(data.subarray(0, whole));
    this.queuedBytes += whole;
    this.advance();
  }

  /** Terminó una síntesis: un byte suelto suyo no se puede juntar con la siguiente. */
  endSegment(): void {
    this.looseByte = undefined;
  }

  /** No viene más audio. Lo que está en cola sigue saliendo a ritmo. */
  end(): void {
    this.ending = true;
    this.advance();
  }

  /** Corta ya: no sale nada más y se liberan las esperas. */
  stop(): void {
    this.stopped = true;
    this.queue = [];
    this.queuedBytes = 0;
    this.looseByte = undefined;
    this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    for (const waiter of this.waiters.splice(0)) waiter.resolve();
  }

  /** Espera a que falten `belowMs` o menos para el final de lo que ya se sintetizó. */
  waitBelow(belowMs: number): Promise<void> {
    return new Promise((resolve) => {
      this.waiters.push({ belowMs, resolve });
      this.advance();
    });
  }

  /** Espera el fin estimado de la reproducción más el margen. Se llama después de `end()`. */
  finished(): Promise<void> {
    return this.waitBelow(-PLAYBACK_TAIL_MS);
  }

  private durationMs(bytes: number): number {
    return bytes === 0 ? 0 : (bytes / 2 / this.sampleRate) * 1000;
  }

  private remainingMs(now: number): number {
    // Sin audio mandado, o ya cortado, no hay nada que esperar.
    if (!this.started || this.stopped) return -Infinity;
    return this.playsUntil - now + this.durationMs(this.queuedBytes);
  }

  /** Manda lo que corresponde a este momento y programa el próximo paso. */
  private advance(): void {
    this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    const now = this.clock.now();
    while (this.queuedBytes > 0 && this.playsUntil - now <= this.leadMs) this.sendNext(now);
    if (this.ending && !this.endSent && !this.stopped && this.queuedBytes === 0) {
      this.endSent = true;
      if (this.started) this.options.onEnd();
    }

    const remaining = this.remainingMs(now);
    const ready = this.waiters.filter((w) => remaining <= w.belowMs);
    this.waiters = this.waiters.filter((w) => remaining > w.belowMs);
    for (const waiter of ready) waiter.resolve();

    const delays = this.waiters.map((w) => remaining - w.belowMs);
    if (this.queuedBytes > 0) delays.push(this.playsUntil - this.leadMs - now);
    if (delays.length > 0) this.timer = this.clock.setTimeout(() => this.advance(), Math.max(1, Math.ceil(Math.min(...delays))));
  }

  private sendNext(now: number): void {
    const head = this.queue[0] as Buffer;
    const maxBytes = Math.max(1, Math.floor((this.sampleRate * MAX_CHUNK_MS) / 1000)) * 2;
    const chunk = head.subarray(0, maxBytes);
    if (chunk.length === head.length) this.queue.shift();
    else this.queue[0] = head.subarray(maxBytes);
    this.queuedBytes -= chunk.length;
    // Si el equipo ya se había quedado sin audio, vuelve a empezar desde ahora.
    this.playsUntil = Math.max(this.playsUntil, now) + this.durationMs(chunk.length);
    if (!this.started) {
      this.started = true;
      this.options.onStart(this.sampleRate);
    }
    this.options.onChunk(chunk);
  }
}
