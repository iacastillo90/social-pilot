import { readFileSync, writeFileSync } from "node:fs";

/** PCM16 mono con su frecuencia. */
export type Pcm = { samples: Int16Array; sampleRate: number };

/** Lee un WAV PCM16 mono (el formato que manda el equipo). */
export function readWav(path: string): Pcm {
  const buf = readFileSync(path);
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") throw new Error(`${path}: no es un WAV`);
  let offset = 12;
  let rate = 0;
  let channels = 0;
  let bits = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt ") {
      channels = buf.readUInt16LE(body + 2);
      rate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
    } else if (id === "data") {
      if (channels !== 1 || bits !== 16) throw new Error(`${path}: se espera PCM16 mono`);
      const data = buf.subarray(body, body + size);
      const samples = new Int16Array(data.length / 2);
      for (let i = 0; i < samples.length; i++) samples[i] = data.readInt16LE(i * 2);
      return { samples, sampleRate: rate };
    }
    offset = body + size + (size % 2);
  }
  throw new Error(`${path}: WAV sin datos`);
}

export function encodeWav(pcm: Pcm): Buffer {
  const data = Buffer.alloc(pcm.samples.length * 2);
  for (let i = 0; i < pcm.samples.length; i++) data.writeInt16LE(pcm.samples[i] ?? 0, i * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "ascii");
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVE", 8, "ascii");
  head.write("fmt ", 12, "ascii");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(pcm.sampleRate, 24);
  head.writeUInt32LE(pcm.sampleRate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "ascii");
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

export function writeWav(path: string, pcm: Pcm): void {
  writeFileSync(path, encodeWav(pcm));
}

export function toBuffer(samples: Int16Array): Buffer {
  const out = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) out.writeInt16LE(samples[i] ?? 0, i * 2);
  return out;
}

/** Tono sintético que el detector de voz toma como habla (no es voz real). */
export function tone(ms: number, sampleRate = 16000, amplitude = 8000, hz = 220): Buffer {
  const n = Math.round((sampleRate * ms) / 1000);
  const out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * hz * i) / sampleRate)), i * 2);
  return out;
}

/** Ruido de fondo pseudoaleatorio y determinista. */
export function noise(ms: number, sampleRate = 16000, amplitude = 40, seed = 1): Buffer {
  const n = Math.round((sampleRate * ms) / 1000);
  const out = Buffer.alloc(n * 2);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out.writeInt16LE(Math.round(((x >>> 0) / 0xffffffff - 0.5) * 2 * amplitude), i * 2);
  }
  return out;
}
