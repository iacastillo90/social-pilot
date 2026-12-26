import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { seeded } from "./clock.js";

export const MIC_RATE = 16_000;
export const TTS_RATE = 22_050;

/** 2,4 s de voz real (dominio público; ver docs/REUTILIZACION.md): dispara el detector de voz como una persona. */
const VOICE_FILE = fileURLToPath(new URL("../../packages/voice-server/tests/fixtures/jfk.pcm", import.meta.url));
/** Dónde hay voz de verdad en esa grabación, en ms. */
const VOICE_FROM_MS = 320;
const VOICE_TO_MS = 2000;
const PROBE = 256;

export function toSamples(pcm: Buffer): Int16Array {
  const out = new Int16Array(pcm.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = pcm.readInt16LE(i * 2);
  return out;
}

export function toBuffer(samples: Int16Array): Buffer {
  const out = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => out.writeInt16LE(s, i * 2));
  return out;
}

export function wav(pcm: Buffer, rate: number): Buffer {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write("WAVEfmt ", 8, "latin1");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "latin1");
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

export function readWav(file: Buffer): { pcm: Buffer; rate: number } {
  if (file.toString("latin1", 0, 4) !== "RIFF" || file.toString("latin1", 8, 12) !== "WAVE") throw new Error("No es un WAV.");
  let rate = 0;
  for (let at = 12; at + 8 <= file.length; ) {
    const id = file.toString("latin1", at, at + 4);
    const size = file.readUInt32LE(at + 4);
    if (id === "fmt ") {
      if (file.readUInt16LE(at + 8) !== 1 || file.readUInt16LE(at + 10) !== 1 || file.readUInt16LE(at + 22) !== 16) {
        throw new Error("El WAV tiene que ser PCM16 mono.");
      }
      rate = file.readUInt32LE(at + 12);
    }
    if (id === "data") return { pcm: file.subarray(at + 8, Math.min(file.length, at + 8 + size)), rate };
    at += 8 + size + (size % 2);
  }
  throw new Error("El WAV no trae audio.");
}

export function resample(input: Int16Array, from: number, to: number): Int16Array {
  if (from === to) return input;
  const out = new Int16Array(Math.floor((input.length * to) / from));
  for (let i = 0; i < out.length; i++) {
    const p = (i * from) / to;
    const k = Math.floor(p);
    const a = input[k] ?? 0;
    const b = input[k + 1] ?? a;
    out[i] = Math.round(a + (b - a) * (p - k));
  }
  return out;
}

type Word = { text: string; at: number };

/**
 * Lo que entra por el micrófono: un piso de ruido muy bajo, más voces y ruidos. Cada palabra queda
 * marcada con un pedacito de audio que no se repite, así el STT falso puede decir qué palabras
 * llegaron enteras al servidor y cuáles se perdieron.
 */
export class MicTrack {
  private samples = new Int16Array(MIC_RATE * 60);
  private filled = 0;
  private readonly random: () => number;
  private readonly words: Word[] = [];
  private readonly voice = toSamples(readFileSync(VOICE_FILE));

  constructor(seed: number) {
    this.random = seeded(seed);
  }

  /** Suma audio desde `atMs`. */
  mix(atMs: number, audio: Int16Array): void {
    const start = Math.round((atMs * MIC_RATE) / 1000);
    this.fill(start + audio.length);
    for (let i = 0; i < audio.length; i++) {
      this.samples[start + i] = Math.max(-32768, Math.min(32767, (this.samples[start + i] as number) + (audio[i] as number)));
    }
  }

  /** Alguien dice `text` desde `atMs`. Devuelve cuándo empieza y termina la voz. */
  say(atMs: number, text: string): { from: number; to: number } {
    this.mix(atMs, this.voice);
    const list = text.split(/\s+/).filter(Boolean);
    list.forEach((word, i) => {
      const ms = atMs + VOICE_FROM_MS + ((i + 0.5) * (VOICE_TO_MS - VOICE_FROM_MS)) / list.length;
      this.words.push({ text: word, at: Math.round((ms * MIC_RATE) / 1000) - PROBE / 2 });
    });
    return { from: atMs + VOICE_FROM_MS, to: atMs + VOICE_TO_MS };
  }

  /** Golpes y teclas: ráfagas cortas y fuertes que no son voz. */
  knocks(atMs: number, ms: number): void {
    for (let t = 0; t < ms; t += 350 + this.random() * 500) {
      const burst = new Int16Array(MIC_RATE * 0.03);
      for (let i = 0; i < burst.length; i++) burst[i] = (this.random() * 2 - 1) * 14_000 * Math.exp(-i / 90);
      this.mix(atMs + t, burst);
    }
  }

  /** Ruido parejo, como un ventilador. */
  hiss(atMs: number, ms: number, amplitude: number): void {
    const noise = new Int16Array((ms * MIC_RATE) / 1000);
    let last = 0;
    for (let i = 0; i < noise.length; i++) {
      last = 0.7 * last + 0.3 * (this.random() * 2 - 1);
      noise[i] = last * amplitude;
    }
    this.mix(atMs, noise);
  }

  read(fromMs: number, toMs: number): Int16Array {
    const [a, b] = [Math.round((fromMs * MIC_RATE) / 1000), Math.round((toMs * MIC_RATE) / 1000)];
    this.fill(b);
    return this.samples.slice(a, b);
  }

  wav(untilMs: number): Buffer {
    return wav(toBuffer(this.read(0, untilMs)), MIC_RATE);
  }

  /** STT falso: las palabras cuyo audio llegó entero, en el orden en que suenan. */
  recognize(pcm: Buffer): string {
    const found: Array<{ text: string; at: number }> = [];
    for (const { text, at } of this.words) {
      if (at + PROBE > this.filled) continue;
      const probe = toBuffer(this.samples.subarray(at, at + PROBE));
      const where = pcm.indexOf(probe);
      if (where >= 0) found.push({ text, at: where });
    }
    return found.sort((a, b) => a.at - b.at).map((w) => w.text).join(" ");
  }

  private fill(length: number): void {
    if (length > this.samples.length) {
      const bigger = new Int16Array(length * 2);
      bigger.set(this.samples);
      this.samples = bigger;
    }
    for (; this.filled < length; this.filled++) this.samples[this.filled] = Math.round((this.random() * 2 - 1) * 6);
  }
}

const TONES = Array.from({ length: 14 }, (_, i) => 300 + 170 * i);
export const TONE_AMPLITUDE = 10_000;

/** TTS falso: cada frase es un tono distinto, así se reconoce en lo que suena. */
export function tone(index: number, ms: number): Buffer {
  const frequency = TONES[index % TONES.length] as number;
  const samples = new Int16Array(Math.round((ms * TTS_RATE) / 1000));
  for (let i = 0; i < samples.length; i++) samples[i] = Math.round(TONE_AMPLITUDE * Math.sin((2 * Math.PI * frequency * i) / TTS_RATE));
  return toBuffer(samples);
}

function power(samples: Int16Array, rate: number, frequency: number): number {
  const k = 2 * Math.cos((2 * Math.PI * frequency) / rate);
  let [a, b] = [0, 0];
  for (const s of samples) [a, b] = [s + k * a - b, a];
  return (a * a + b * b - k * a * b) / (samples.length * samples.length);
}

export type Sound = { at: number; rate: number; samples: Int16Array };
export type Heard = { tone: number; from: number; to: number; peak: number };
const WINDOW_MS = 10;

/** Todo lo que salió por el parlante, en su momento. Los huecos son silencio. */
export class SpeakerTrack {
  readonly sounds: Sound[] = [];

  add(at: number, rate: number, samples: Int16Array): void {
    const last = this.sounds.at(-1);
    const end = last ? last.at + Math.round((last.samples.length * 1000) / last.rate) : -1;
    if (last && last.rate === rate && Math.abs(end - at) <= 1) {
      const joined = new Int16Array(last.samples.length + samples.length);
      joined.set(last.samples);
      joined.set(samples, last.samples.length);
      last.samples = joined;
    } else {
      this.sounds.push({ at, rate, samples });
    }
  }

  /** Último instante con sonido (ms), o -1. */
  get end(): number {
    const last = this.sounds.at(-1);
    return last ? last.at + (last.samples.length * 1000) / last.rate : -1;
  }

  wav(untilMs: number): Buffer {
    const out = new Int16Array(Math.ceil((Math.max(untilMs, this.end) * TTS_RATE) / 1000) + 1);
    for (const { at, rate, samples } of this.sounds) {
      const piece = resample(samples, rate, TTS_RATE);
      const start = Math.round((at * TTS_RATE) / 1000);
      out.set(piece.subarray(0, Math.max(0, out.length - start)), start);
    }
    return wav(toBuffer(out), TTS_RATE);
  }

  /** Tramos seguidos del mismo tono. `tone` -1 es sonido que no es del TTS falso (la campana). */
  heard(): Heard[] {
    const out: Heard[] = [];
    for (const { at, rate, samples } of this.sounds) {
      const size = Math.round((rate * WINDOW_MS) / 1000);
      for (let i = 0; i < samples.length; i += size) {
        const window = samples.subarray(i, i + size);
        let peak = 0;
        for (const s of window) peak = Math.max(peak, Math.abs(s));
        const from = at + (i * 1000) / rate;
        const to = from + (window.length * 1000) / rate;
        if (peak < 20) continue;
        const last = out.at(-1);
        let id = -1;
        if (rate === TTS_RATE) {
          const powers = TONES.map((f) => power(window, rate, f));
          id = powers.indexOf(Math.max(...powers));
        }
        // La ventana en la que cambia la frase, o un resto corto, va con lo anterior.
        const short = window.length < size;
        if (last && from - last.to < 1.5 && (last.tone === id || short)) {
          last.to = to;
          last.peak = Math.max(last.peak, peak);
        } else out.push({ tone: id, from, to, peak });
      }
    }
    return out;
  }
}
