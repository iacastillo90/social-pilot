import { describe, expect, it } from "vitest";

import { SpeakerModel, volumeGain } from "./speaker.js";

const RATE = 22050;
const ms = (n: number) => Buffer.alloc(Math.round((RATE * n) / 1000) * 2, 1);

describe("cola del parlante simulado", () => {
  it("suena en orden a la frecuencia del audio y cuenta los huecos", () => {
    const s = new SpeakerModel(1024 * 1024);
    s.begin(RATE);
    s.write(0, ms(100));
    s.write(50, ms(100));
    expect(s.endsAt()).toBeCloseTo(200, 0);
    s.write(400, ms(100)); // llegó tarde: hueco de 200 ms
    expect(s.stats.underruns).toBe(1);
    s.render(600);
    expect(s.stats.playedMs).toBe(300);
  });

  it("descarta el resto de la respuesta cuando no entra, como el firmware", () => {
    const s = new SpeakerModel(RATE * 2); // 1 s de cola
    s.begin(RATE);
    s.write(0, ms(800));
    s.write(0, ms(400)); // no entra
    s.write(900, ms(100)); // ya entraría, pero esa respuesta quedó cortada
    expect(s.stats.droppedMs).toBeCloseTo(500, 0);
    s.begin(RATE);
    s.write(900, ms(100));
    expect(s.endsAt()).toBeCloseTo(1000, 0);
  });

  it("audio_stop corta lo que suena y nada viejo vuelve a sonar", () => {
    const s = new SpeakerModel();
    s.begin(RATE);
    s.write(0, ms(1000));
    s.stop(300);
    expect(s.stats.cutMs).toBeCloseTo(700, 0);
    s.write(310, ms(100)); // resto del turno viejo
    expect(s.endsAt()).toBe(300);
    s.begin(RATE);
    s.write(320, ms(100));
    expect(s.endsAt()).toBeCloseTo(420, 0);
  });

  it("usa la curva de volumen del firmware", () => {
    expect(volumeGain(100)).toBe(1);
    expect(volumeGain(50)).toBe(0.25);
    expect(volumeGain(0)).toBe(0);
  });
});
