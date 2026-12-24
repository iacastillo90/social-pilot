import { afterEach, describe, expect, it } from "vitest";

import { createVoiceServer, type VoiceServer } from "../src/server.js";
import { TestClient, type Msg } from "./client.js";

const PORT = 18771;
const URL = `ws://127.0.0.1:${PORT}`;
const MIC_RATE = 16000;
const TTS_RATE = 22050;

function tone(ms: number, amplitude = 8000): Buffer {
  const n = (MIC_RATE * ms) / 1000;
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * 220 * i) / MIC_RATE)), i * 2);
  return buf;
}

function stream(client: TestClient, audio: Buffer): void {
  const step = (MIC_RATE * 2 * 40) / 1000;
  for (let i = 0; i < audio.length; i += step) client.sendBinary(audio.subarray(i, i + step));
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Reproduce el problema 1.1: el TTS genera 20 s de audio en 1 s y la persona
 * habla a los 1,5 s, cuando el equipo todavía está reproduciendo.
 */
describe("interrumpir mientras el equipo todavía reproduce", () => {
  let server: VoiceServer | undefined;

  afterEach(async () => {
    await server?.stop();
  });

  it("sends audio_stop and nothing else from the old turn, even if the TTS already finished", async () => {
    let turns = 0;
    server = createVoiceServer({
      port: PORT,
      authToken: "secret",
      processAudio: async () => "hola",
      respond: async () => {
        turns += 1;
        return turns === 1 ? "Una respuesta larga." : "";
      },
      speak: async (_text, _session, { signal, onChunk }) => {
        for (let i = 0; i < 20 && !signal.aborted; i++) {
          onChunk({ pcm: Buffer.alloc(TTS_RATE * 2, 1), sampleRate: TTS_RATE });
          await wait(50);
        }
      },
    });
    await server.start();

    const client = await TestClient.connect(undefined, URL);
    client.send({ type: "auth", token: "secret", deviceId: "esp32-01", protocol: 1 });
    await client.until("state");
    client.send({ type: "audio_start", sampleRate: MIC_RATE, format: "pcm16", vad: true });
    stream(client, Buffer.concat([tone(500), tone(900, 10)]));
    const before: Msg[] = await client.until("audio_start");
    expect(before.some((m) => m.type === "audio_stop")).toBe(false);

    await wait(1500);
    const spokeAt = performance.now();
    stream(client, tone(300));
    const during = await client.until("audio_stop", 2000);
    expect(performance.now() - spokeAt).toBeLessThan(300);

    const audioMs = during.reduce((ms, m) => ms + (m.data ? m.data.length / 2 / (TTS_RATE / 1000) : 0), 0);
    // 1,5 s de reproducción, 400 ms de adelanto y margen para el reloj del equipo de pruebas.
    expect(audioMs).toBeLessThan(2500);

    await wait(300);
    client.send({ type: "ping" });
    const after = await client.until("pong");
    expect(after.filter((m) => m.type === "binary")).toHaveLength(0);
    client.close();
  });
});
