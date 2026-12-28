import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createVoiceServer, type VoiceServer, type VoiceServerConfig } from "../src/server.js";
import { TestClient, type Msg } from "./client.js";
import { FakeClock } from "./clock.js";

const PORT = 18773;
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

const audioMs = (msgs: Msg[]): number => msgs.reduce((ms, m) => ms + (m.data ? (m.data.length / 2 / TTS_RATE) * 1000 : 0), 0);
/** Tipos de los mensajes, sin repetir los binarios seguidos ni contar los pong de `drain`. */
const types = (msgs: Msg[]): string[] =>
  msgs
    .map((m) => (m.type === "state" ? `state:${String(m.state)}` : m.type))
    .filter((t, i, all) => t !== "pong" && !(t === "binary" && all[i - 1] === "binary"));

/** Todo lo que el servidor ya mandó. */
function drain(client: TestClient): Promise<Msg[]> {
  client.send({ type: "ping" });
  return client.until("pong");
}

/** El reloj del servidor es falso: nada depende de cuánto tarde la máquina de pruebas. */
describe("VoiceServer: el turno dura lo que suena", () => {
  let server: VoiceServer;
  let clock: FakeClock;

  beforeEach(() => {
    clock = new FakeClock();
  });

  afterEach(async () => {
    await server.stop();
  });

  /** Un asistente cuyo TTS entrega `ms` de audio de una vez. */
  async function start(ms: number, config: Partial<VoiceServerConfig> = {}): Promise<void> {
    server = createVoiceServer({
      port: PORT,
      authToken: "secret",
      clock,
      processAudio: async () => "hola",
      respond: async () => "Una respuesta.",
      speak: async (_text, _session, { onChunk }) =>
        onChunk({ pcm: Buffer.alloc(Math.round((TTS_RATE * ms) / 1000) * 2, 1), sampleRate: TTS_RATE }),
      ...config,
    });
    await server.start();
  }

  async function connect(protocol = 1): Promise<TestClient> {
    const client = await TestClient.connect(undefined, URL);
    client.send({ type: "auth", token: "secret", deviceId: "esp32-01", protocol });
    await client.until(protocol ? "state" : "auth_ok");
    return client;
  }

  /** Modo VAD: la persona dice una frase y el equipo empieza a reproducir la respuesta. */
  async function ask(client: TestClient): Promise<Msg[]> {
    client.send({ type: "audio_start", sampleRate: MIC_RATE, format: "pcm16", vad: true });
    stream(client, Buffer.concat([tone(500), tone(900, 10)]));
    return [...(await client.until("audio_start")), ...(await drain(client))];
  }

  function pushToTalk(client: TestClient): void {
    client.send({ type: "audio_start", sampleRate: MIC_RATE, format: "pcm16" });
    client.sendBinary(Buffer.alloc(3200, 1));
    client.send({ type: "audio_end" });
  }

  it.each([
    ["al inicio", 0, false],
    ["a la mitad", 5000, false],
    ["con todo mandado pero todavía sonando", 9900, true],
    ["dentro del margen final", 10_150, true],
  ])("hablar encima %s manda audio_stop y nada más del turno viejo", async (_name, at, allSent) => {
    await start(10_000);
    const client = await connect();
    const before = await ask(client);
    await clock.advance(at);
    before.push(...(await drain(client)));
    expect(types(before).includes("audio_end")).toBe(allSent);
    expect(audioMs(before)).toBeLessThanOrEqual(Math.min(10_000, at + 500) + 1);
    expect(types(before).at(-1)).not.toBe("state:listening");

    // El reloj no avanza: el corte no espera nada. Los 300 ms de reloj real los mide barge-in.test.ts.
    stream(client, tone(100));
    expect(types(await drain(client))).toEqual(["audio_stop", "state:listening"]);
    await clock.advance(20_000);
    expect(types(await drain(client))).toEqual([]);
    client.close();
  });

  it("cuando terminó de sonar vuelve a escuchar y hablar ya no corta nada", async () => {
    await start(1000);
    const client = await connect();
    await ask(client);
    await clock.advance(1199);
    expect(types(await drain(client))).toEqual(["binary", "audio_end"]);
    await clock.advance(2);
    expect(types(await drain(client))).toEqual(["state:listening"]);
    stream(client, tone(100));
    expect(types(await drain(client))).toEqual([]);
    client.close();
  });

  it.each([
    ["cancel", { type: "cancel" }, "state:listening"],
    ["audio_start", { type: "audio_start", sampleRate: MIC_RATE, format: "pcm16" }, "state:listening"],
    ["un audio_start inválido", { type: "audio_start", sampleRate: 1, format: "pcm16" }, "state:idle"],
    ["confirm", { type: "confirm", decision: "approve" }, "state:thinking"],
  ])("%s también corta lo que todavía suena", async (_name, message, state) => {
    await start(1000);
    const client = await connect();
    await ask(client);
    await clock.advance(900);
    await drain(client);
    client.send(message);
    const after = types(await drain(client));
    expect(after[0]).toBe("audio_stop");
    expect(after).toContain(state);
    client.close();
  });

  it("el turno cortado no cierra al que lo reemplaza", async () => {
    await start(3000);
    const client = await connect();
    await ask(client);
    await clock.advance(1000);
    client.send({ type: "confirm", decision: "approve" });
    await client.until("audio_stop");
    await client.until("audio_start");
    await drain(client);
    // El primero habría terminado a los 3,2 s; el segundo empezó en 1 s.
    await clock.advance(3000);
    expect(types(await drain(client))).toEqual(["binary", "audio_end"]);
    await clock.advance(300);
    expect(types(await drain(client))).toEqual(["state:listening"]);
    client.close();
  });

  it("una respuesta que suena se corta si termina la frase que se estaba grabando", async () => {
    await start(5000);
    const client = await connect();
    client.send({ type: "audio_start", sampleRate: MIC_RATE, format: "pcm16" });
    client.sendBinary(Buffer.alloc(3200, 1));
    client.send({ type: "confirm", decision: "approve" });
    await client.until("audio_start");
    client.send({ type: "audio_end" });
    const msgs = await client.until("transcription");
    expect(types(msgs)).toContain("audio_stop");
    client.close();
  });

  it("apagar el micrófono mientras responde no corta: sigue en speaking hasta el final", async () => {
    await start(1000);
    const client = await connect();
    await ask(client);
    client.send({ type: "audio_end" });
    client.send({ type: "wake_word_detected" });
    expect(types(await drain(client))).toEqual(["ready"]);
    await clock.advance(1300);
    expect(types(await drain(client))).toEqual(["binary", "audio_end", "state:idle"]);
    client.close();
  });

  it("un ruido corta la voz y el estado no queda en speaking", async () => {
    let heard = 0;
    await start(5000, { processAudio: async () => (++heard === 1 ? "hola" : "") });
    const client = await connect();
    await ask(client);
    stream(client, Buffer.concat([tone(200), tone(900, 10)]));
    await client.until("transcription");
    expect(types(await drain(client))).toEqual(["state:listening"]);
    await clock.advance(10_000);
    expect(types(await drain(client))).toEqual([]);
    client.close();
  });

  it("si el modelo falla con audio ya mandado, ese audio termina de sonar y se puede cortar", async () => {
    await start(2000, {
      respond: async (_text, _session, { onText }) => {
        onText?.("Primera frase de la respuesta. Segunda frase ");
        await vi.waitFor(() => expect(clock.pending).toBe(1));
        throw new Error("sin modelo");
      },
    });
    const client = await connect();
    pushToTalk(client);
    const msgs = await client.until("error");
    expect(msgs.at(-1)).toMatchObject({ code: "PROCESSING_ERROR", message: "sin modelo" });
    await clock.advance(1900);
    expect(types(await drain(client))).toEqual(["binary", "audio_end"]);
    client.send({ type: "cancel" });
    expect(types(await drain(client))).toEqual(["audio_stop", "state:idle"]);
    client.close();
  });

  it("las métricas salen sin esperar a que termine de sonar", async () => {
    await start(30_000, {
      respond: async () => `Primera parte ${"de una respuesta larga ".repeat(3)}. Segunda parte de la respuesta.`,
    });
    const client = await connect();
    pushToTalk(client);
    await client.until("audio_start");
    await drain(client);
    // La segunda frase espera a que queden 10 s de audio.
    await clock.advance(21_000);
    const metrics = (await drain(client)).find((m) => m.type === "metrics");
    expect(metrics?.totalMs).toBe(0);
    client.close();
  });

  it("el protocolo 0 también va a ritmo y un audio_start lo corta sin mensajes nuevos", async () => {
    await start(10_000);
    const client = await connect(0);
    pushToTalk(client);
    const msgs = await client.until("audio_start");
    msgs.push(...(await drain(client)));
    expect(types(msgs)).toEqual(["transcription", "response_text", "audio_start", "binary"]);
    expect(audioMs(msgs)).toBeLessThanOrEqual(500);
    await clock.advance(4000);
    msgs.push(...(await drain(client)));
    expect(audioMs(msgs)).toBeGreaterThan(4300);
    expect(audioMs(msgs)).toBeLessThanOrEqual(4500);

    client.send({ type: "audio_start", sampleRate: MIC_RATE, format: "pcm16" });
    await drain(client);
    await clock.advance(20_000);
    expect(types(await drain(client))).toEqual([]);
    client.close();
  });

  it("los avisos van a ritmo, ocupan al equipo mientras suenan y se cortan hablando encima", async () => {
    await start(2000);
    const client = await connect();
    client.send({ type: "audio_start", sampleRate: MIC_RATE, format: "pcm16", vad: true });
    await drain(client);

    const first = server.announce("n1", "Recordatorio: sacar la basura");
    let firstDone = false;
    void first.then(() => (firstDone = true));
    const msgs = await drain(client);
    expect(types(msgs)).toEqual(["announce", "state:speaking", "audio_start", "binary"]);
    expect(audioMs(msgs)).toBeLessThanOrEqual(500);
    await clock.advance(1900);
    expect(types(await drain(client))).toEqual(["binary", "audio_end"]);
    // Ya se mandó todo, pero sigue sonando: no está libre para otro.
    expect(server.canAnnounce()).toBe(false);
    expect(await server.announce("n2", "Otro")).toBe(0);
    expect(firstDone).toBe(false);
    await clock.advance(400);
    expect(await first).toBe(1);
    expect(types(await drain(client))).toEqual(["state:listening"]);

    const third = server.announce("n3", "Recordatorio: regar las plantas");
    await drain(client);
    await clock.advance(1900);
    await drain(client);
    stream(client, tone(100));
    expect(types(await drain(client))).toEqual(["audio_stop", "state:listening"]);
    expect(await third).toBe(1);
    client.close();
  });

  it("al desconectarse o apagar el servidor no quedan temporizadores", async () => {
    await start(10_000);
    const idle = clock.pending; // Solo el ping periódico a las conexiones.
    expect(idle).toBe(1);
    const client = await connect();
    await ask(client);
    expect(clock.pending).toBe(idle + 1);
    client.close();
    await vi.waitFor(() => expect(server.connectionCount()).toBe(0));
    expect(clock.pending).toBe(idle);

    const other = await connect();
    await ask(other);
    expect(clock.pending).toBe(idle + 1);
    await server.stop();
    expect(clock.pending).toBe(0);
  });
});
