import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { SILERO_FRAME_SAMPLES, SILERO_MODEL_PATH, SileroModel } from "../src/silero.js";
import { EnergyVad, SileroVad, type VoiceDetector } from "../src/vad.js";

const RATE = 16000;
const fixture = (name: string): Buffer => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

/** 2,4 s de voz real (discurso de Kennedy, dominio público) y lo que da el modelo ONNX oficial en cada trozo. */
const speech = fixture("jfk.pcm");
const official = JSON.parse(fixture("jfk-silero.json").toString()) as number[];

const model = SileroModel.load();
const silence = (ms: number): Buffer => Buffer.alloc((RATE * ms * 2) / 1000);

/** Golpes secos de ruido, como teclas o una taza sobre la mesa, cada 400 ms. */
function knocks(count: number): Buffer {
  let seed = 7;
  const random = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return (seed / 2147483648) * 2 - 1;
  };
  const step = RATE * 0.4;
  const length = RATE * 0.1;
  const buf = Buffer.alloc(step * count * 2);
  for (let k = 0; k < count; k++) {
    for (let i = 0; i < length; i++) buf.writeInt16LE(Math.round(12000 * random() * Math.exp((-4 * i) / length)), (k * step + i) * 2);
  }
  return buf;
}

const types = (vad: VoiceDetector, audio: Buffer): string[] => vad.push(audio).map((e) => e.type);

describe("SileroModel", () => {
  it("gives the same probabilities as the official ONNX model", () => {
    const stream = model.stream();
    official.forEach((expected, i) => {
      const frame = Int16Array.from({ length: SILERO_FRAME_SAMPLES }, (_, k) => speech.readInt16LE((i * SILERO_FRAME_SAMPLES + k) * 2));
      expect(stream.process(frame)).toBeCloseTo(expected, 4);
    });
  });

  it("rejects a file that is not the expected model", () => {
    expect(() => new SileroModel(Buffer.from("no"))).toThrow(/safetensors/);
    expect(() => new SileroModel(readFileSync(SILERO_MODEL_PATH).subarray(0, 100_000))).toThrow(/Silero/);
  });
});

describe("SileroVad", () => {
  it("detects the start, the pause and the end of real speech", () => {
    const vad = new SileroVad(model);
    const events = vad.push(Buffer.concat([speech, silence(1000)]));
    expect(events.map((e) => e.type)).toEqual(["speech_start", "pause", "speech_end"]);
    expect((events[0]?.sample ?? 0) / RATE).toBeCloseTo(0.32, 1);
    expect(vad.inSpeech).toBe(false);
  });

  it("gives the same events however the audio is split", () => {
    const audio = Buffer.concat([speech, silence(1000)]);
    const whole = new SileroVad(model).push(audio);
    const vad = new SileroVad(model);
    const split = [];
    for (let i = 0; i < audio.length; i += 333) split.push(...vad.push(audio.subarray(i, i + 333)));
    expect(split).toEqual(whole);
  });

  it("does not take knocks for speech, unlike the energy detector", () => {
    const audio = knocks(20);
    expect(types(new EnergyVad({ sampleRate: RATE }), audio)).toContain("speech_start");
    expect(types(new SileroVad(model), audio)).toEqual([]);
  });

  it("ignores speech that is too quiet, such as leftover echo", () => {
    const quiet = Buffer.alloc(speech.length);
    for (let i = 0; i < speech.length; i += 2) quiet.writeInt16LE(Math.round(speech.readInt16LE(i) / 200), i);
    expect(types(new SileroVad(model), quiet)).toEqual([]);
  });

  it("keeps each connection apart", () => {
    const alone = types(new SileroVad(model), Buffer.concat([speech, silence(1000)]));
    const a = new SileroVad(model);
    const b = new SileroVad(model);
    const events: string[] = [];
    const audio = Buffer.concat([speech, silence(1000)]);
    for (let i = 0; i < audio.length; i += 1024) {
      events.push(...types(a, audio.subarray(i, i + 1024)));
      b.push(knocks(1).subarray(0, 1024));
    }
    expect(events).toEqual(alone);
  });
});
