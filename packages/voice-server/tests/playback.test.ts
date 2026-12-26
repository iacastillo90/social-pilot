import { beforeEach, describe, expect, it } from "vitest";

import { PacedPlayback } from "../src/playback.js";
import { MAX_SPEECH_AHEAD_MS, SpeechQueue, type SpeakFn } from "../src/speech.js";
import { FakeClock, FakePlayer } from "./clock.js";

const RATE = 22050;
const pcmOf = (ms: number, fill = 1): Buffer => Buffer.alloc(Math.round((RATE * ms) / 1000) * 2, fill);

let clock: FakeClock;
let player: FakePlayer;
let log: string[];
let sent: Buffer[];

beforeEach(() => {
  clock = new FakeClock();
  player = new FakePlayer(clock, RATE);
  log = [];
  sent = [];
});

function onChunk(pcm: Buffer): void {
  player.receive(pcm);
  sent.push(pcm);
  if (log.at(-1) !== "audio") log.push("audio");
}

describe("PacedPlayback", () => {
  function playback(leadMs?: number): PacedPlayback {
    return new PacedPlayback({ clock, leadMs, onStart: (rate) => log.push(`start ${rate}`), onChunk, onEnd: () => log.push("end") });
  }

  it("nunca se adelanta más que lo configurado más un trozo, ni manda trozos de más de 100 ms", async () => {
    for (const leadMs of [undefined, 1000]) {
      player = new FakePlayer(clock, RATE);
      const p = playback(leadMs);
      p.push(pcmOf(5000), RATE);
      p.end();
      await clock.advance(6000);
      expect(player.receivedMs).toBeCloseTo(5000, 0);
      expect(player.maxChunkMs).toBeLessThanOrEqual(100);
      expect(player.maxLeadMs).toBeLessThanOrEqual((leadMs ?? 400) + 100);
      expect(player.maxLeadMs).toBeGreaterThan(leadMs ?? 400);
      expect(player.gaps).toBe(0);
    }
  });

  it("no corta muestras cuando los trozos llegan con bytes impares", async () => {
    const audio = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
    const p = playback();
    for (let i = 0; i < audio.length; i += 7) p.push(audio.subarray(i, i + 7), RATE);
    p.end();
    await clock.advance(1000);
    expect(sent.every((chunk) => chunk.length % 2 === 0)).toBe(true);
    expect(Buffer.concat(sent).equals(audio)).toBe(true);
  });

  it("un byte suelto al final de una síntesis no corre las muestras de la siguiente", async () => {
    const p = playback();
    p.push(Buffer.from([1, 1, 9]), RATE);
    p.endSegment();
    p.push(Buffer.from([2, 2, 3, 3]), RATE);
    expect([...Buffer.concat(sent)]).toEqual([1, 1, 2, 2, 3, 3]);
  });

  it("si se quedó sin audio, la reproducción vuelve a empezar cuando llega más", async () => {
    const p = playback();
    p.push(pcmOf(300), RATE);
    await clock.advance(5000);
    p.push(pcmOf(2000), RATE);
    // No recupera el tiempo perdido mandando todo junto.
    expect(player.receivedMs).toBeLessThan(300 + 501);
    p.end();
    let over = false;
    void p.finished().then(() => (over = true));
    await clock.advance(2199);
    expect(over).toBe(false);
    await clock.advance(2);
    expect(over).toBe(true);
  });

  it("avisa el final con el último trozo y termina 200 ms después de que deja de sonar", async () => {
    const p = playback();
    p.push(pcmOf(1000), RATE);
    p.end();
    let over = false;
    void p.finished().then(() => (over = true));
    await clock.advance(499);
    expect(log).toEqual([`start ${RATE}`, "audio"]);
    await clock.advance(101);
    expect(log).toEqual([`start ${RATE}`, "audio", "end"]);
    expect(player.leftMs).toBeGreaterThan(300);
    await clock.advance(599);
    expect(over).toBe(false);
    await clock.advance(2);
    expect(over).toBe(true);
    expect(clock.pending).toBe(0);
  });

  it("sin audio no avisa inicio ni final y no espera nada", async () => {
    const p = playback();
    p.end();
    await p.finished();
    expect(log).toEqual([]);
  });

  it("al cortar no sale nada más, se liberan las esperas y no quedan temporizadores", async () => {
    const p = playback();
    p.push(pcmOf(5000), RATE);
    const waiting = p.waitBelow(1000);
    await clock.advance(1000);
    const received = player.receivedMs;
    p.stop();
    await waiting;
    await p.finished();
    p.push(pcmOf(1000), RATE);
    p.end();
    expect(clock.pending).toBe(0);
    await clock.advance(5000);
    expect(player.receivedMs).toBe(received);
    expect(log).not.toContain("end");
  });
});

describe("SpeechQueue", () => {
  function speech(speak: SpeakFn, signal = new AbortController().signal): SpeechQueue {
    return new SpeechQueue({
      speak,
      signal,
      clock,
      onAudioStart: () => log.push("start"),
      onChunk,
      onAudioEnd: () => log.push("end"),
      onError: (error) => log.push(`error: ${error.message}`),
    });
  }

  const sleep = (ms: number): Promise<void> => new Promise((resolve) => clock.setTimeout(resolve, ms));

  it("una respuesta de 60 s suena sin huecos y sin sintetizar todo por adelantado", async () => {
    let synthesizedMs = 0;
    let maxStoredMs = 0;
    // 12 frases de 5 s; como Piper, entrega cada una entera después de 2 s de cálculo.
    const queue = speech(async (_text, options) => {
      await sleep(2000);
      options.onChunk({ pcm: pcmOf(5000), sampleRate: RATE });
      synthesizedMs += 5000;
      maxStoredMs = Math.max(maxStoredMs, synthesizedMs - player.receivedMs);
    });
    const text = Array.from({ length: 12 }, (_, i) => `Esta es la frase número ${i + 1} de la respuesta.`).join(" ");
    let playedAt = 0;
    const done = queue.finish(text).then(() => queue.played()).then(() => (playedAt = clock.now()));
    await clock.advance(70_000);
    await done;

    expect(player.receivedMs).toBeCloseTo(60_000, 0);
    expect(player.gaps).toBe(0);
    expect(player.maxLeadMs).toBeLessThanOrEqual(500);
    expect(maxStoredMs).toBeLessThanOrEqual(MAX_SPEECH_AHEAD_MS + 5000);
    // 2 s hasta la primera frase, 60 s de audio y el margen.
    expect(playedAt).toBeGreaterThanOrEqual(62_200);
    expect(playedAt).toBeLessThan(62_210);
    // Lo que se esperó sin sintetizar queda aparte del tiempo de trabajo (12 síntesis de 2 s).
    expect(queue.pausedMs).toBeGreaterThan(20_000);
  });

  it("si la síntesis falla a mitad, suena lo que ya había y se cierra el audio", async () => {
    let calls = 0;
    const queue = speech(async (_text, options) => {
      calls += 1;
      options.onChunk({ pcm: pcmOf(1000), sampleRate: RATE });
      throw new Error("sin voz");
    });
    const done = queue.finish("Primera frase de la respuesta. Segunda frase de la respuesta.").then(() => queue.played());
    await clock.advance(1300);
    await done;
    expect(calls).toBe(1);
    expect(log).toEqual(["start", "audio", "error: sin voz", "audio", "end"]);
    expect(player.receivedMs).toBeCloseTo(1000, 0);
  });

  it("cortar mientras espera para sintetizar no empieza la frase siguiente", async () => {
    const controller = new AbortController();
    let calls = 0;
    const queue = speech(async (_text, options) => {
      calls += 1;
      options.onChunk({ pcm: pcmOf(20_000), sampleRate: RATE });
    }, controller.signal);
    const done = queue.finish("Primera frase de la respuesta. Segunda frase de la respuesta.");
    await clock.advance(1000);
    controller.abort();
    await done;
    await queue.played();
    expect(calls).toBe(1);
    expect(clock.pending).toBe(0);
    expect(log).toEqual(["start", "audio"]);
  });
});
