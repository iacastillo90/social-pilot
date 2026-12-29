import { afterEach, describe, expect, it, vi } from "vitest";

import { createVoiceServer, type VoiceServer, type VoiceServerConfig } from "../src/server.js";
import { TestClient } from "./client.js";

const PORT = 18797;
const RATE = 16000;

function tone(ms: number, amplitude = 8000): Buffer {
  const n = (RATE * ms) / 1000;
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * 220 * i) / RATE)), i * 2);
  return buf;
}
const phrase = (): Buffer => Buffer.concat([tone(500), tone(900, 10)]);

function stream(client: TestClient, audio: Buffer): void {
  const step = (RATE * 2 * 40) / 1000;
  for (let i = 0; i < audio.length; i += step) client.sendBinary(audio.subarray(i, i + step));
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Un tiempo para que algo que no debe pasar tenga ocasión de pasar. */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 80));

describe("VoiceServer: hablar mientras el asistente transcribe o piensa", () => {
  let server: VoiceServer | undefined;
  let client: TestClient | undefined;

  afterEach(async () => {
    client?.close();
    await server?.stop();
  });

  async function start(config: Partial<VoiceServerConfig>): Promise<TestClient> {
    server = createVoiceServer({ port: PORT, authToken: "secret", continuationMs: 0, ...config });
    await server.start();
    client = await TestClient.connect(undefined, `ws://127.0.0.1:${PORT}`);
    client.send({ type: "auth", token: "secret", deviceId: "x", protocol: 1 });
    await client.until("state");
    client.send({ type: "audio_start", sampleRate: RATE, format: "pcm16", vad: true });
    return client;
  }

  it("seguir hablando durante la transcripción no pierde la primera frase", async () => {
    const stt = [deferred<string>(), deferred<string>()];
    let n = 0;
    const respond = vi.fn(async () => "listo");
    const c = await start({ processAudio: () => stt[n++]!.promise, respond });
    stream(c, phrase());
    await vi.waitFor(() => expect(n).toBe(1));
    stream(c, phrase());
    await vi.waitFor(() => expect(n).toBe(2));
    stt[1]!.resolve("a las diez"); // La segunda termina antes que la primera.
    await settle();
    expect(respond).not.toHaveBeenCalled();
    stt[0]!.resolve("agenda una reunión");
    const msgs = await c.until("response_text");
    expect(msgs.filter((m) => m.type === "transcription").at(-1)).toMatchObject({ text: "agenda una reunión a las diez", continued: true });
    expect(respond).toHaveBeenLastCalledWith("agenda una reunión a las diez", expect.anything(), expect.anything());
  });

  it("un ruido mientras piensa no reinicia la respuesta", async () => {
    const answer = deferred<string>();
    let n = 0;
    let signal: AbortSignal | undefined;
    const respond = vi.fn((_t: string, _s: unknown, options: { signal: AbortSignal }) => {
      signal = options.signal;
      return answer.promise;
    });
    const c = await start({ processAudio: async () => (++n === 1 ? "hola" : "[BLANK_AUDIO]"), respond });
    stream(c, phrase());
    await vi.waitFor(() => expect(respond).toHaveBeenCalledTimes(1));
    stream(c, phrase());
    await vi.waitFor(() => expect(n).toBe(2));
    await settle();
    expect(signal?.aborted).toBe(false);
    answer.resolve("¡Hola!");
    const msgs = await c.until("response_text");
    expect(msgs.at(-1)).toMatchObject({ text: "¡Hola!" });
    expect(respond).toHaveBeenCalledTimes(1);
  });

  it("no le habla encima: espera a saber qué dijo y, si fue ruido, responde", async () => {
    const answer = deferred<string>();
    const noise = deferred<string>();
    let n = 0;
    const c = await start({
      processAudio: () => (++n === 1 ? Promise.resolve("hola") : noise.promise),
      respond: () => answer.promise,
      speak: async (_t, _s, { onChunk }) => onChunk({ pcm: Buffer.alloc(320, 1), sampleRate: RATE }),
    });
    const seen: string[] = [];
    stream(c, phrase());
    await c.until("conversation");
    stream(c, phrase());
    await vi.waitFor(() => expect(n).toBe(2));
    answer.resolve("¡Hola!");
    seen.push(...(await c.until("response_text")).map((m) => m.type));
    await settle();
    noise.resolve("");
    expect((await c.next()).type).toBe("audio_start");
    expect(seen).not.toContain("audio_start");
  });

  it("hablar durante la primera síntesis retiene el audio, y otra frase corta el turno sin repetir lo ya respondido", async () => {
    const synth = deferred<void>();
    const texts: string[] = [];
    let n = 0;
    let synthesizing = false;
    const c = await start({
      processAudio: async () => (++n === 1 ? "hola" : "qué hora es"),
      respond: async (text) => {
        texts.push(text);
        return "Respuesta.";
      },
      speak: async (_t, _s, { onChunk }) => {
        synthesizing = true;
        if (texts.length === 1) await synth.promise;
        onChunk({ pcm: Buffer.alloc(320, 1), sampleRate: RATE });
      },
    });
    stream(c, phrase());
    await vi.waitFor(() => expect(synthesizing).toBe(true));
    stream(c, tone(500));
    await settle();
    synth.resolve();
    await settle();
    stream(c, tone(900, 10));
    const msgs = await c.until("audio_start");
    expect(texts).toEqual(["hola", "qué hora es"]);
    expect(msgs.filter((m) => m.type === "transcription")).toHaveLength(2);
    expect(msgs.filter((m) => m.type === "transcription").at(-1)).not.toHaveProperty("continued");
  });

  it("cancelar descarta también lo que se estaba transcribiendo", async () => {
    const late = deferred<string>();
    let n = 0;
    const respond = vi.fn((_t: string, _s: unknown, { signal }: { signal: AbortSignal }) =>
      new Promise<string>((_r, reject) => signal.addEventListener("abort", () => reject(new Error("abort")))));
    const c = await start({ processAudio: () => (++n === 1 ? Promise.resolve("hola") : late.promise), respond });
    stream(c, phrase());
    await vi.waitFor(() => expect(respond).toHaveBeenCalledTimes(1));
    stream(c, phrase());
    await vi.waitFor(() => expect(n).toBe(2));
    c.send({ type: "cancel" });
    await settle();
    late.resolve("algo más");
    await settle();
    expect(respond).toHaveBeenCalledTimes(1);
  });
});
