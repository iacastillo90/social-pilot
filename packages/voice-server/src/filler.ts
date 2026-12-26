import type { Clock } from './playback.js';

/**
 * Frase corta mientras el asistente trabaja: si empieza a usar una herramienta
 * y todavía no dijo nada, al rato dice "Un momento, lo reviso." para que el
 * silencio no parezca un cuelgue. Una sola vez por turno y nunca después de que
 * empezó la respuesta. La frase solo suena: no es parte de la respuesta ni se
 * guarda en la conversación.
 */

export const FILLER_PHRASES = ['Un momento, lo reviso.', 'Dame un segundo.', 'Ya lo veo.', 'Un momento, por favor.'] as const;

/** Cuánto se espera desde que arranca la herramienta antes de decir la frase. */
export const DEFAULT_FILLER_DELAY_MS = 700;

export type WorkingFillerConfig = {
  delayMs?: number | undefined;
  /** Frases a turnarse; por defecto, `FILLER_PHRASES`. */
  phrases?: readonly string[] | undefined;
};

/** Va turnando las frases, para que no suene siempre igual. */
export class FillerPhrases {
  private next = 0;

  constructor(private readonly phrases: readonly string[] = FILLER_PHRASES) {
    if (phrases.length === 0) throw new Error('Hace falta al menos una frase de espera.');
  }

  pick(): string {
    const phrase = this.phrases[this.next % this.phrases.length] as string;
    this.next += 1;
    return phrase;
  }
}

/** Lo que vigila un turno: una herramienta en curso sin nada dicho todavía. */
export class WorkingFiller {
  private timer: unknown;
  private done = false;

  constructor(
    private readonly options: {
      clock: Clock;
      delayMs: number;
      /** Dice la frase; se llama como mucho una vez. */
      say: () => void;
      /** Si ya sonó o se está diciendo la respuesta (o se cortó el turno). */
      started: () => boolean;
    },
  ) {}

  /** Empezó una herramienta: si nada habló todavía, la frase queda programada. */
  toolStarted(): void {
    if (this.done || this.timer !== undefined || this.options.started()) return;
    this.timer = this.options.clock.setTimeout(() => {
      this.timer = undefined;
      if (this.done || this.options.started()) return;
      this.done = true;
      this.options.say();
    }, this.options.delayMs);
  }

  /** Llegó texto de la respuesta o se terminó el turno: ya no hace falta. */
  cancel(): void {
    this.done = true;
    if (this.timer !== undefined) this.options.clock.clearTimeout(this.timer);
    this.timer = undefined;
  }
}

function isOff(value: string | undefined): boolean {
  return ['off', '0', 'false', 'no'].includes(value?.trim().toLowerCase() ?? '');
}

/** `VOICE_FILLER=off` la apaga (encendida por defecto); `VOICE_FILLER_MS` cambia la espera (default 700). */
export function workingFillerFromEnv(env: NodeJS.ProcessEnv): WorkingFillerConfig | undefined {
  if (isOff(env.VOICE_FILLER)) return undefined;
  const raw = env.VOICE_FILLER_MS?.trim();
  if (!raw) return { delayMs: DEFAULT_FILLER_DELAY_MS };
  const delayMs = Number(raw);
  if (!Number.isInteger(delayMs) || delayMs < 100 || delayMs > 10_000) throw new Error(`VOICE_FILLER_MS inválido: ${raw}`);
  return { delayMs };
}
