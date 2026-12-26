import type { Clock } from "@social-pilot/voice-server";

export const immediate = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Reloj de la simulación: solo avanza con `advance`, y los temporizadores corren en orden. */
export class SimClock implements Clock {
  private time = 0;
  private nextId = 1;
  private readonly timers = new Map<number, { at: number; run: () => void }>();

  /** `epoch`: hora real, en ms desde 1970, del instante 0. */
  constructor(readonly epoch: number) {}

  now = (): number => this.time;
  wallNow = (): number => this.epoch + this.time;
  date = (): Date => new Date(this.wallNow());

  setTimeout = (run: () => void, ms: number): number => {
    this.timers.set(this.nextId, { at: this.time + Math.max(0, ms), run });
    return this.nextId++;
  };

  clearTimeout = (id: unknown): void => {
    this.timers.delete(id as number);
  };

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error("cancelado"));
      const id = this.setTimeout(resolve, ms);
      signal?.addEventListener("abort", () => {
        this.clearTimeout(id);
        reject(new Error("cancelado"));
      }, { once: true });
    });
  }

  /** Avanza hasta `target` y devuelve cuántos temporizadores corrieron. */
  async advanceTo(target: number): Promise<number> {
    let ran = 0;
    for (;;) {
      let next: { id: number; at: number; run: () => void } | undefined;
      // A igual hora, primero el que se pidió antes (el Map conserva ese orden).
      for (const [id, timer] of this.timers) if (timer.at <= target && (!next || timer.at < next.at)) next = { id, ...timer };
      if (!next) break;
      this.timers.delete(next.id);
      this.time = Math.max(this.time, next.at);
      next.run();
      ran += 1;
      await immediate();
    }
    this.time = Math.max(this.time, target);
    return ran;
  }
}

/** Números al azar repetibles (mulberry32). */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
