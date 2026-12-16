import { describe, expect, it } from "vitest";

import { EnergyVad, frameDb } from "../src/vad.js";

const RATE = 16000;

/** PCM16 de una senoidal (voz) o ruido bajo (silencio) de cierta duración. */
function tone(ms: number, amplitude = 8000): Buffer {
  const n = (RATE * ms) / 1000;
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * 220 * i) / RATE)), i * 2);
  return buf;
}
const silence = (ms: number): Buffer => tone(ms, 20);

describe("EnergyVad", () => {
  it("measures frame level in dBFS", () => {
    expect(frameDb(new Int16Array(320))).toBe(-100);
    expect(frameDb(new Int16Array(320).fill(32767))).toBeCloseTo(0, 0);
  });

  it("detects start, an inner pause and the end of speech", () => {
    const vad = new EnergyVad({ sampleRate: RATE });
    const events = [
      ...vad.push(silence(400)),
      ...vad.push(tone(600)),
      ...vad.push(silence(400)),
      ...vad.push(tone(500)),
      ...vad.push(silence(1000)),
    ].map((e) => e.type);
    // La segunda pausa llega antes del fin: permite transcribir el último trozo antes.
    expect(events).toEqual(["speech_start", "pause", "pause", "speech_end"]);
    expect(vad.inSpeech).toBe(false);
  });

  it("ignores a short click", () => {
    const vad = new EnergyVad({ sampleRate: RATE });
    expect(vad.push(Buffer.concat([silence(300), tone(20), silence(300)]))).toEqual([]);
  });

  it("works with chunks that split frames and samples", () => {
    const vad = new EnergyVad({ sampleRate: RATE });
    const audio = Buffer.concat([silence(200), tone(400), silence(900)]);
    const events = [];
    for (let i = 0; i < audio.length; i += 333) events.push(...vad.push(audio.subarray(i, i + 333)));
    expect(events.map((e) => e.type)).toEqual(["speech_start", "pause", "speech_end"]);
    const start = events[0]?.sample ?? 0;
    expect(start).toBeGreaterThanOrEqual(RATE * 0.18);
    expect(start).toBeLessThanOrEqual(RATE * 0.22);
  });

  it("learns steady background noise and still hears speech over it", () => {
    const vad = new EnergyVad({ sampleRate: RATE });
    vad.push(tone(6000, 600)); // un ventilador constante
    expect(vad.inSpeech).toBe(false);
    expect(vad.push(tone(600, 600))).toEqual([]);
    expect(vad.push(tone(300, 9000)).map((e) => e.type)).toEqual(["speech_start"]);
  });
});
