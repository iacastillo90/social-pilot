import { describe, expect, it } from "vitest";

import { Downsampler, floatToPcm16, Pcm16Decoder, voiceWsUrl } from "../src/voice-audio";

describe("voice audio helpers", () => {
  it("downsamples 48 kHz to 16 kHz across chunk boundaries", () => {
    const ds = new Downsampler(48000, 16000);
    const ramp = Float32Array.from({ length: 30 }, (_, i) => i);
    const a = ds.push(ramp.slice(0, 7));
    const b = ds.push(ramp.slice(7));
    const out = [...a, ...b];
    expect(out).toHaveLength(10);
    // Cada salida promedia tres entradas: (0+1+2)/3, (3+4+5)/3...
    expect(out[0]).toBeCloseTo(1);
    expect(out[3]).toBeCloseTo(10);
    expect(out[9]).toBeCloseTo(28);
  });

  it("handles non-integer ratios without drifting", () => {
    const ds = new Downsampler(44100, 16000);
    let total = 0;
    for (let i = 0; i < 100; i++) total += ds.push(new Float32Array(441).fill(0.5)).length;
    expect(Math.abs(total - 16000)).toBeLessThanOrEqual(1);
  });

  it("converts float samples to clipped little-endian PCM16", () => {
    const view = new DataView(floatToPcm16(Float32Array.from([0, 1, -1, 2, -0.5])));
    expect([0, 1, 2, 3, 4].map((i) => view.getInt16(i * 2, true))).toEqual([0, 32767, -32768, 32767, -16384]);
  });

  it("decodes PCM16 split in odd-sized chunks", () => {
    const bytes = new Uint8Array(floatToPcm16(Float32Array.from([0.5, -0.25, 0])));
    const dec = new Pcm16Decoder();
    const out = [...dec.push(bytes.slice(0, 3)), ...dec.push(bytes.slice(3))];
    expect(out).toHaveLength(3);
    expect(out[0]).toBeCloseTo(0.5, 3);
    expect(out[1]).toBeCloseTo(-0.25, 3);
  });

  it("builds the same-origin WebSocket URL", () => {
    expect(voiceWsUrl({ protocol: "https:", host: "pilot.example" }, "/voice")).toBe("wss://pilot.example/voice");
    expect(voiceWsUrl({ protocol: "http:", host: "localhost:8090" }, "voice")).toBe("ws://localhost:8090/voice");
  });
});
