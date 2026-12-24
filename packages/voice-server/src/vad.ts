import { SILERO_FRAME_SAMPLES, SILERO_SAMPLE_RATE, type SileroModel, type SileroStream } from "./silero.js";

/**
 * Detectores de voz para PCM16 mono, pensados para el servidor. El de Silero es el
 * que se usa; el de energía queda de respaldo: no necesita modelo y su piso de ruido
 * se adapta solo a un ventilador de fondo, pero confunde un golpe con voz.
 *
 * Emiten:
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

const TURN_DEFAULTS = { startMs: 60, pauseMs: 350, endMs: 750 };
const ENERGY_DEFAULTS = { frameMs: 20, marginDb: 10, minSpeechDb: -50 };
const INITIAL_FLOOR_DB = -60;

/** Nivel RMS de una trama PCM16 en dBFS (silencio absoluto: -100). */
export function frameDb(samples: Int16Array): number {
  if (samples.length === 0) return -100;
  let sum = 0;
  for (const s of samples) sum += s * s;
  const rms = Math.sqrt(sum / samples.length) / 32768;
  return rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100;
}

/** Junta tramas con voz y sin voz en frases. Cada detector solo decide si una trama tiene voz. */
abstract class SpeechDetector {
  private readonly opts: typeof TURN_DEFAULTS;
  private readonly frameMs: number;
  private carry = Buffer.alloc(0);
  private sample = 0;
  private speaking = false;
  private voicedRun = 0;
  private silentRun = 0;
  private paused = false;

  protected constructor(
    sampleRate: number,
    private readonly frameSamples: number,
    options: Partial<typeof TURN_DEFAULTS>,
  ) {
    this.opts = { ...TURN_DEFAULTS, ...options };
    this.frameMs = (frameSamples / sampleRate) * 1000;
  }

  protected abstract isVoice(frame: Int16Array): boolean;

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

  /** Vuelve al estado inicial sin olvidar lo aprendido del ambiente. */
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
      const event = this.frame(this.isVoice(frame));
      this.sample += this.frameSamples;
      if (event) events.push(event);
    }
    this.carry = Buffer.from(data.subarray(offset));
    return events;
  }

  private ms(frames: number): number {
    return frames * this.frameMs;
  }

  private frame(voiced: boolean): VadEvent | undefined {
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

/** Detector por energía: sin modelo y para cualquier frecuencia. */
export class EnergyVad extends SpeechDetector {
  private readonly marginDb: number;
  private readonly minSpeechDb: number;
  private floorDb = INITIAL_FLOOR_DB;

  constructor(options: VadOptions) {
    const { sampleRate, frameMs, marginDb, minSpeechDb, ...turn } = { ...ENERGY_DEFAULTS, ...options };
    super(sampleRate, Math.max(1, Math.round((sampleRate * frameMs) / 1000)), turn);
    this.marginDb = marginDb;
    this.minSpeechDb = minSpeechDb;
  }

  protected isVoice(frame: Int16Array): boolean {
    const db = frameDb(frame);
    const voiced = db >= Math.max(this.floorDb + this.marginDb, this.minSpeechDb);

    // El piso sigue al ruido: baja rápido y sube despacio. También sube (muy
    // despacio) con "voz" sostenida: un ventilador constante deja de contar como
    // voz en unos segundos, mientras que la voz real tiene silencios entre
    // palabras que lo vuelven a bajar.
    const rate = db < this.floorDb ? 0.2 : voiced ? 0.01 : 0.02;
    this.floorDb += (db - this.floorDb) * rate;
    return voiced;
  }
}

/** Con qué probabilidad empieza y con cuál deja de contar como voz (los valores que recomienda Silero). */
const SILERO_START = 0.5;
const SILERO_STOP = 0.35;

/**
 * Detector con Silero VAD: distingue la voz de golpes, teclas y ruido de fondo.
 * Para empezar exige el mismo nivel mínimo que el de energía, así un resto de eco muy bajo no cuenta como voz.
 */
export class SileroVad extends SpeechDetector {
  private readonly stream: SileroStream;
  private readonly minSpeechDb: number;
  private voiced = false;

  constructor(model: SileroModel, options: Omit<VadOptions, "sampleRate" | "frameMs" | "marginDb"> = {}) {
    const { minSpeechDb = ENERGY_DEFAULTS.minSpeechDb, ...turn } = options;
    super(SILERO_SAMPLE_RATE, SILERO_FRAME_SAMPLES, turn);
    this.stream = model.stream();
    this.minSpeechDb = minSpeechDb;
  }

  protected isVoice(frame: Int16Array): boolean {
    const probability = this.stream.process(frame);
    // El nivel mínimo solo cuenta para empezar: dentro de la frase cortaría los finales de palabra suaves.
    this.voiced =
      probability >= (this.voiced ? SILERO_STOP : SILERO_START) && (this.inSpeech || frameDb(frame) >= this.minSpeechDb);
    return this.voiced;
  }
}

export type VoiceDetector = EnergyVad | SileroVad;
