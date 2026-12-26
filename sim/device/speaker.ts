/**
 * Lo que haría el parlante del ESP32 con el audio que llega: una cola acotada
 * que se consume a la frecuencia del audio, como `play_queue.c` del firmware.
 *
 * - La cola guarda como mucho `capacityBytes` sin sonar (el firmware reserva
 *   512 KB en PSRAM). Si una respuesta no entra, se descarta el resto de esa
 *   respuesta, igual que el firmware: se oye el principio entero.
 * - `stop` (audio_stop) corta en el acto: lo que no sonó se pierde.
 * - El volumen se aplica con la misma curva cuadrática que `sp_volume_gain_q15`.
 *
 * Todo en milisegundos de un reloj que pasa quien lo usa.
 */

export const FIRMWARE_PLAY_BUFFER_BYTES = 512 * 1024;
/** Frecuencia del WAV de salida (la de Piper). */
export const OUTPUT_RATE = 22050;

type Segment = { start: number; end: number; pcm: Int16Array; rate: number; gain: number; response: number };

export type SpeakerStats = {
  /** Audio que sonó, en ms. */
  playedMs: number;
  /** Audio descartado porque no entraba en la cola, en ms. */
  droppedMs: number;
  /** Audio que se cortó con audio_stop sin llegar a sonar, en ms. */
  cutMs: number;
  /** Huecos dentro de una respuesta (el audio llegó tarde). */
  underruns: number;
  /** Máximo de audio en cola sin sonar, en bytes. */
  maxQueuedBytes: number;
};

export function volumeGain(volume: number): number {
  const v = Math.max(0, Math.min(100, volume)) / 100;
  return v * v;
}

export class SpeakerModel {
  private segments: Segment[] = [];
  private rate = OUTPUT_RATE;
  private response = 0;
  private dropping = false;
  private lastEndOfResponse = -1;
  readonly stats: SpeakerStats = { playedMs: 0, droppedMs: 0, cutMs: 0, underruns: 0, maxQueuedBytes: 0 };

  constructor(
    private readonly capacityBytes = FIRMWARE_PLAY_BUFFER_BYTES,
    private volume = 70,
  ) {}

  setVolume(volume: number): void {
    this.volume = volume;
  }

  /** Nueva respuesta (audio_start del servidor). */
  begin(rate: number): void {
    this.rate = rate;
    this.response += 1;
    this.dropping = false;
    this.lastEndOfResponse = -1;
  }

  /** Cuándo se queda sin audio. */
  endsAt(): number {
    return this.segments.at(-1)?.end ?? 0;
  }

  /** Bytes en cola que todavía no sonaron, en el momento `now`. */
  queuedBytes(now: number): number {
    let bytes = 0;
    for (const s of this.segments) {
      if (s.end <= now) continue;
      const from = Math.max(s.start, now);
      bytes += ((s.end - from) / 1000) * s.rate * 2;
    }
    return Math.round(bytes);
  }

  playing(now: number): boolean {
    return this.endsAt() > now;
  }

  write(now: number, pcm: Buffer): void {
    const samples = new Int16Array(pcm.length >> 1);
    for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2);
    const ms = (samples.length / this.rate) * 1000;
    if (this.dropping) {
      this.stats.droppedMs += ms;
      return;
    }
    const queued = this.queuedBytes(now);
    if (queued + samples.length * 2 > this.capacityBytes) {
      this.dropping = true;
      this.stats.droppedMs += ms;
      return;
    }
    const start = Math.max(now, this.endsAt());
    if (this.lastEndOfResponse >= 0 && start > this.lastEndOfResponse + 1) this.stats.underruns += 1;
    const seg: Segment = { start, end: start + ms, pcm: samples, rate: this.rate, gain: volumeGain(this.volume), response: this.response };
    this.segments.push(seg);
    this.lastEndOfResponse = seg.end;
    this.stats.maxQueuedBytes = Math.max(this.stats.maxQueuedBytes, queued + samples.length * 2);
  }

  /** audio_stop: corta lo que suena y vacía la cola. */
  stop(now: number): void {
    const kept: Segment[] = [];
    for (const s of this.segments) {
      if (s.end <= now) kept.push(s);
      else if (s.start < now) {
        const keep = Math.floor(((now - s.start) / 1000) * s.rate);
        this.stats.cutMs += s.end - now;
        kept.push({ ...s, end: now, pcm: s.pcm.subarray(0, keep) });
      } else this.stats.cutMs += s.end - s.start;
    }
    this.segments = kept;
    this.dropping = true; // hasta el próximo audio_start
    this.lastEndOfResponse = -1;
  }

  /** Lo que sonó hasta `now`, a OUTPUT_RATE, desde el momento 0. */
  render(now: number): Int16Array {
    const total = Math.ceil((now / 1000) * OUTPUT_RATE);
    const out = new Int16Array(total);
    let played = 0;
    for (const s of this.segments) {
      const end = Math.min(s.end, now);
      if (end <= s.start) continue;
      played += end - s.start;
      const first = Math.floor((s.start / 1000) * OUTPUT_RATE);
      const last = Math.min(total, Math.floor((end / 1000) * OUTPUT_RATE));
      for (let i = first; i < last; i++) {
        const src = Math.floor(((i - first) / OUTPUT_RATE) * s.rate);
        out[i] = Math.round((s.pcm[src] ?? 0) * s.gain);
      }
    }
    this.stats.playedMs = Math.round(played);
    return out;
  }
}
