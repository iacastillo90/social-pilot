import type { Clock } from "../src/playback.js";

/** Deja correr las promesas pendientes. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Reloj que solo avanza cuando la prueba lo pide. */
export class FakeClock implements Clock {
  private time = 0;
  private timers = new Map<number, { at: number; run: () => void }>();
  private nextId = 1;

  now = (): number => this.time;

  setTimeout = (run: () => void, ms: number): number => {
    this.timers.set(this.nextId, { at: this.time + ms, run });
    return this.nextId++;
  };

  clearTimeout = (id: unknown): void => {
    this.timers.delete(id as number);
  };

  get pending(): number {
    return this.timers.size;
  }

  async advance(ms: number): Promise<void> {
    const target = this.time + ms;
    await settle();
    for (;;) {
      const next = [...this.timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      this.timers.delete(next[0]);
      this.time = Math.max(this.time, next[1].at);
      next[1].run();
      await settle();
    }
    this.time = target;
    await settle();
  }
}

/** Equipo que reproduce lo que le llega: mide el adelanto y los huecos. */
export class FakePlayer {
  receivedMs = 0;
  maxLeadMs = 0;
  maxChunkMs = 0;
  gaps = 0;
  private emptyAt: number | undefined;

  constructor(
    private readonly clock: Clock,
    private readonly rate: number,
  ) {}

  receive = (pcm: Buffer): void => {
    const now = this.clock.now();
    const ms = (pcm.length / 2 / this.rate) * 1000;
    if (this.emptyAt !== undefined && now > this.emptyAt + 0.001) this.gaps += 1;
    this.emptyAt = Math.max(this.emptyAt ?? now, now) + ms;
    this.receivedMs += ms;
    this.maxChunkMs = Math.max(this.maxChunkMs, ms);
    this.maxLeadMs = Math.max(this.maxLeadMs, this.emptyAt - now);
  };

  /** Cuánto le queda por sonar. */
  get leftMs(): number {
    return Math.max(0, (this.emptyAt ?? 0) - this.clock.now());
  }
}
