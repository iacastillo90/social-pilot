/**
 * Detector de voz por energía para PCM16 mono, pensado para el servidor: no
 * necesita modelos y corre en microsegundos por trama. El piso de ruido se
 * adapta solo, así funciona igual en una pieza silenciosa que con un
 * ventilador de fondo.
 *
 * Emite:
 * - `speech_start` cuando hay voz sostenida (descarta clics y golpes sueltos),
 * - `pause` en un silencio corto dentro de la frase (sirve para transcribir por partes),
 * - `speech_end` cuando el silencio dura lo suficiente para dar el turno por terminado.
 */

export type VadEvent =
  | { type: "speech_start"; sample: number }
  | { type: "pause"; sample: number }
  /** `afterPause`: no hubo voz desde la última pausa (lo que siguió fue solo silencio). */
  | { type: "speech_end"; sample: number; afterPause: boolean };

export type VadOptions = {
  sampleRate: number;
  /** Duración de cada trama analizada. */
  frameMs?: number;
  /** Voz sostenida necesaria para empezar (descarta ruidos breves). */
  startMs?: number;
  /** Silencio que marca una pausa dentro de la frase. */
  pauseMs?: number;
  /** Silencio que termina el turno. */
  endMs?: number;
  /** Cuánto debe superar la voz al piso de ruido, en dB. */
  marginDb?: number;
  /** Nivel mínimo para considerar voz, en dBFS, aunque el ruido sea muy bajo. */
  minSpeechDb?: number;
};

const DEFAULTS = { frameMs: 20, startMs: 60, pauseMs: 350, endMs: 750, marginDb: 10, minSpeechDb: -50 };
const INITIAL_FLOOR_DB = -60;

/** Nivel RMS de una trama PCM16 en dBFS (silencio absoluto: -100). */
export function frameDb(samples: Int16Array): number {
  if (samples.length === 0) return -100;
  let sum = 0;
  for (const s of samples) sum += s * s;
  const rms = Math.sqrt(sum / samples.length) / 32768;
  return rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100;
}

export class EnergyVad {
  private readonly opts: Required<VadOptions>;
  private readonly frameSamples: number;
  private carry = Buffer.alloc(0);
  private sample = 0;
  private floorDb = INITIAL_FLOOR_DB;
  private speaking = false;
  private voicedRun = 0;
  private silentRun = 0;
  private paused = false;

  constructor(options: VadOptions) {
    this.opts = { ...DEFAULTS, ...options };
    this.frameSamples = Math.max(1, Math.round((this.opts.sampleRate * this.opts.frameMs) / 1000));
  }

  /** Si la persona está hablando ahora mismo (entre speech_start y speech_end). */
  get inSpeech(): boolean {
    return this.speaking;
  }

  /** Hubo una pausa y desde entonces solo silencio. */
  get silentSincePause(): boolean {
    return this.speaking && this.paused;
  }

  /** Muestras procesadas desde el inicio. */
  get position(): number {
    return this.sample;
  }

  /** Vuelve al estado inicial sin olvidar el piso de ruido aprendido. */
  reset(): void {
    this.speaking = false;
    this.voicedRun = 0;
    this.silentRun = 0;
    this.paused = false;
  }

  push(chunk: Buffer): VadEvent[] {
    const data = this.carry.length ? Buffer.concat([this.carry, chunk]) : chunk;
    const frameBytes = this.frameSamples * 2;
    const events: VadEvent[] = [];
    let offset = 0;
    for (; offset + frameBytes <= data.length; offset += frameBytes) {
      const frame = new Int16Array(this.frameSamples);
      for (let i = 0; i < this.frameSamples; i++) frame[i] = data.readInt16LE(offset + i * 2);
      const event = this.frame(frameDb(frame));
      this.sample += this.frameSamples;
      if (event) events.push(event);
    }
    this.carry = Buffer.from(data.subarray(offset));
    return events;
  }

  private ms(frames: number): number {
    return frames * this.opts.frameMs;
  }

  private frame(db: number): VadEvent | undefined {
    const threshold = Math.max(this.floorDb + this.opts.marginDb, this.opts.minSpeechDb);
    const voiced = db >= threshold;

    // El piso sigue al ruido: baja rápido y sube despacio. También sube (muy
    // despacio) con "voz" sostenida: un ventilador constante deja de contar como
    // voz en unos segundos, mientras que la voz real tiene silencios entre
    // palabras que lo vuelven a bajar.
    const rate = db < this.floorDb ? 0.2 : voiced ? 0.01 : 0.02;
    this.floorDb += (db - this.floorDb) * rate;

    if (!this.speaking) {
      this.voicedRun = voiced ? this.voicedRun + 1 : 0;
      if (this.ms(this.voicedRun) >= this.opts.startMs) {
        this.speaking = true;
        this.silentRun = 0;
        this.paused = false;
        const startFrames = this.voicedRun - 1;
        return { type: "speech_start", sample: this.sample - startFrames * this.frameSamples };
      }
      return undefined;
    }

    if (voiced) {
      this.silentRun = 0;
      this.paused = false;
      return undefined;
    }
    this.silentRun += 1;
    const silence = this.ms(this.silentRun);
    if (silence >= this.opts.endMs) {
      const afterPause = this.paused;
      this.reset();
      return { type: "speech_end", sample: this.sample + this.frameSamples, afterPause };
    }
    if (!this.paused && silence >= this.opts.pauseMs) {
      this.paused = true;
      return { type: "pause", sample: this.sample + this.frameSamples };
    }
    return undefined;
  }
}
