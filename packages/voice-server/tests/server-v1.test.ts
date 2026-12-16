import { afterEach, describe, expect, it, vi } from "vitest";

import { createVoiceServer, type VoiceServer, type VoiceServerConfig } from "../src/server.js";
import { TestClient, type Msg } from "./client.js";

const PORT = 18766;
const URL = `ws://127.0.0.1:${PORT}`;
const RATE = 16000;

function tone(ms: number, amplitude = 8000): Buffer {
  const n = (RATE * ms) / 1000;
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(amplitude * Math.sin((2 * Math.PI * 220 * i) / RATE)), i * 2);
  return buf;
}
const silence = (ms: number): Buffer => tone(ms, 10);

/** Manda audio en trozos de 40 ms, como un micrófono. */
function stream(client: TestClient, audio: Buffer): void {
  const step = (RATE * 2 * 40) / 1000;
  for (let i = 0; i < audio.length; i += step) client.sendBinary(audio.subarray(i, i + step));
}

const types = (msgs: Msg[]): string[] => msgs.map((m) => (m.type === "state" ? `state:${String(m.state)}` : m.type));

describe("VoiceServer protocolo v1", () => {
  let server: VoiceServer;

  afterEach(async () => {
    if (server) await server.stop();
  });

  async function start(config: Omit<VoiceServerConfig, "port">): Promise<void> {
    server = createVoiceServer({ port: PORT, authToken: "secret", ...config });
    await server.start();
  }

  async function v1(extra: Record<string, unknown> = {}): Promise<TestClient> {
    const client = await TestClient.connect(undefined, URL);
    client.send({ type: "auth", token: "secret", deviceId: "esp32-01", protocol: 1, ...extra });
    const ok = await client.next();
    expect(ok).toMatchObject({ type: "auth_ok", protocol: 1, features: expect.arrayContaining(["vad", "stream_tts"]) });
    expect(await client.next()).toEqual({ type: "state", state: "idle" });
    return client;
  }

  function pushToTalk(client: TestClient): void {
    client.send({ type: "audio_start", sampleRate: RATE, format: "pcm16" });
    client.sendBinary(Buffer.alloc(3200, 1));
    client.send({ type: "audio_end" });
  }

  it("speaks the first sentence while the model is still writing", async () => {
    const spoken: string[] = [];
    let firstSpoken!: () => void;
    const firstSentence = new Promise<void>((resolve) => (firstSpoken = resolve));
    await start({
      processAudio: async () => "¿cuántos posts me quedan?",
      respond: async (_text, _session, { onText }) => {
        onText?.("Hola Ivan, ya revisé tus cupos. ");
        // Sin voz en streaming esto no termina nunca: la prueba se colgaría.
        await firstSentence;
        onText?.("Te quedan tres publicaciones hoy.");
        return "Hola Ivan, ya revisé tus cupos. Te quedan tres publicaciones hoy.";
      },
      speak: async (text, _session, { onChunk }) => {
        spoken.push(text);
        onChunk({ pcm: Buffer.from([1, 2, 3, 4]), sampleRate: 22050 });
        firstSpoken();
      },
    });

    const client = await v1();
    pushToTalk(client);
    const msgs = await client.until("metrics");

    expect(types(msgs)).toEqual([
      "state:listening",
      "state:thinking",
      "transcription",
      "conversation",
      "response_delta",
      "audio_start",
      "state:speaking",
      "binary",
      "response_delta",
      "response_text",
      "binary",
      "audio_end",
      "metrics",
    ]);
    expect(spoken).toEqual(["Hola Ivan, ya revisé tus cupos.", "Te quedan tres publicaciones hoy."]);
    const metrics = msgs.at(-1) as Msg;
    expect(metrics.firstAudioMs).toEqual(expect.any(Number));
    expect(metrics.totalMs as number).toBeGreaterThanOrEqual(metrics.firstAudioMs as number);
    expect(await client.next()).toEqual({ type: "state", state: "idle" });
    client.close();
  });

  it("detects the end of speech on the server and transcribes long speech in chunks", async () => {
    const heard: number[] = [];
    const respond = vi.fn(async (text: string) => `oí: ${text}`);
    await start({
      sttChunkMs: 1000,
      processAudio: async (audio) => {
        heard.push(audio.length);
        return heard.length === 1 ? "uno" : "dos";
      },
      respond,
    });

    const client = await v1();
    client.send({ type: "audio_start", sampleRate: RATE, format: "pcm16", vad: true });
    stream(client, Buffer.concat([silence(400), tone(1500), silence(450), tone(600), silence(1000)]));

    const msgs = await client.until("response_text");
    expect(msgs.find((m) => m.type === "transcription")?.text).toBe("uno dos");
    expect(respond).toHaveBeenCalledWith("uno dos", expect.anything(), expect.anything());
    // Dos trozos: la cola de silencio después de la última pausa no se transcribe.
    expect(heard).toHaveLength(2);
    // El inicio incluye el audio previo (sin cortar la primera sílaba) y no todo el silencio inicial.
    expect(heard[0]).toBeGreaterThan(RATE * 2 * 1.5);
    expect(heard[0]).toBeLessThan(RATE * 2 * 2.5);
    // Sigue escuchando: no hace falta otro audio_start para la siguiente frase.
    expect(await client.until("metrics")).toBeTruthy();
    expect(await client.next()).toEqual({ type: "state", state: "listening" });
    client.close();
  });

  it("stops talking when the person speaks over it (barge-in)", async () => {
    let speakSignal: AbortSignal | undefined;
    let calls = 0;
    await start({
      processAudio: async () => "hola",
      respond: async () => {
        calls += 1;
        return calls === 1 ? "Una respuesta larga que se va a cortar." : "segunda";
      },
      speak: async (_text, _session, { signal, onChunk }) => {
        if (calls > 1) return;
        speakSignal = signal;
        onChunk({ pcm: Buffer.from([1, 2]), sampleRate: 22050 });
        await new Promise<void>((_r, reject) => signal.addEventListener("abort", () => reject(new Error("abort")), { once: true }));
      },
    });

    const client = await v1();
    client.send({ type: "audio_start", sampleRate: RATE, format: "pcm16", vad: true });
    stream(client, Buffer.concat([tone(500), silence(900)]));
    await client.until("binary");

    stream(client, tone(300));
    const msgs = await client.until("audio_stop");
    expect(speakSignal?.aborted).toBe(true);
    expect(types(msgs)).not.toContain("audio_end");
    expect(await client.next()).toEqual({ type: "state", state: "listening" });
    client.close();
  });

  it("keeps what was said when the person goes on talking before the answer", async () => {
    const texts: string[] = [];
    let n = 0;
    await start({
      processAudio: async () => (++n === 1 ? "mañana a las diez" : "agenda una reunión"),
      respond: async (text, _session, { signal }) => {
        texts.push(text);
        if (texts.length === 1) {
          await new Promise<void>((_r, reject) => signal.addEventListener("abort", () => reject(new Error("abort")), { once: true }));
        }
        return "listo";
      },
    });

    const client = await v1();
    client.send({ type: "audio_start", sampleRate: RATE, format: "pcm16", vad: true });
    stream(client, Buffer.concat([tone(500), silence(900)]));
    await vi.waitFor(() => expect(texts).toHaveLength(1));
    stream(client, Buffer.concat([tone(500), silence(900)]));

    await client.until("response_text");
    expect(texts).toEqual(["mañana a las diez", "mañana a las diez agenda una reunión"]);
    client.close();
  });

  it("ignores noise-only transcriptions", async () => {
    const respond = vi.fn(async () => "x");
    await start({ processAudio: async () => "[BLANK_AUDIO]", respond });
    const client = await v1();
    pushToTalk(client);
    const msgs = await client.until("transcription");
    expect(msgs.at(-1)).toMatchObject({ text: "" });
    expect(await client.next()).toEqual({ type: "state", state: "idle" });
    expect(respond).not.toHaveBeenCalled();
    client.close();
  });

  it("sends a button decision as an explicit confirmation", async () => {
    const respond = vi.fn(async (_text: string, _s: unknown, options: { confirmation?: string }) => `decisión: ${options.confirmation}`);
    await start({ respond });
    const client = await v1();
    client.send({ type: "confirm", decision: "approve" });
    const msgs = await client.until("response_text");
    expect(msgs.at(-1)).toMatchObject({ text: "decisión: approve" });
    expect(respond.mock.calls[0]?.[0]).toBe("");
    client.close();
  });

  it("forwards tools and permission requests", async () => {
    await start({
      processAudio: async () => "publicalo",
      respond: async (_t, _s, { onEvent }) => {
        onEvent?.({ type: "tool_call", id: "c1", tool: "linkedin_execute_approved", args: { actionId: "a1" } });
        onEvent?.({ type: "confirmation_required", id: "c1", tool: "linkedin_execute_approved", args: { actionId: "a1" } });
        return "¿Lo publico?";
      },
    });
    const client = await v1();
    pushToTalk(client);
    const msgs = await client.until("response_text");
    expect(msgs).toContainEqual({ type: "tool", id: "c1", name: "linkedin_execute_approved", status: "running" });
    expect(msgs).toContainEqual({ type: "confirmation_required", tool: "linkedin_execute_approved", args: { actionId: "a1" } });
    client.close();
  });

  it("lets only a dashboard ticket pick the conversation", async () => {
    const seen: string[] = [];
    await start({
      verifyTicket: (ticket) => ticket === "ticket-ok",
      processAudio: async () => "hola",
      respond: async (_t, session) => {
        seen.push(`${session.client}:${session.conversationId}`);
        return "ok";
      },
    });

    const dashboard = await TestClient.connect(undefined, URL);
    dashboard.send({ type: "auth", token: "ticket-ok", deviceId: "x", protocol: 1, conversationId: "chat-conv-0001" });
    await dashboard.until("state");
    pushToTalk(dashboard);
    expect((await dashboard.until("conversation")).at(-1)).toMatchObject({ id: "chat-conv-0001" });
    await dashboard.until("response_text");

    const device = await v1({ conversationId: "chat-conv-0001" });
    pushToTalk(device);
    const conv = (await device.until("conversation")).at(-1);
    expect(conv?.id).not.toBe("chat-conv-0001");
    await device.until("response_text");

    expect(seen[0]).toBe("dashboard:chat-conv-0001");
    expect(seen[1]?.startsWith("device:")).toBe(true);
    dashboard.close();
    device.close();
  });

  it("rejects a wrong ticket like a wrong token", async () => {
    await start({ verifyTicket: () => false });
    const client = await TestClient.connect(undefined, URL);
    client.send({ type: "auth", token: "nope", deviceId: "x", protocol: 1 });
    expect(await client.next()).toMatchObject({ type: "auth_error" });
  });

  it("announces a reminder on idle devices and lets the person cut it", async () => {
    let speaking!: () => void;
    const started = new Promise<void>((resolve) => (speaking = resolve));
    await start({
      speak: async (_text, _session, { signal, onChunk }) => {
        onChunk({ pcm: Buffer.alloc(320), sampleRate: 22050 });
        speaking();
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      },
    });
    expect(server.canAnnounce()).toBe(false);
    const device = await v1();
    expect(server.canAnnounce()).toBe(true);

    const done = server.announce("n1", "Recordatorio: sacar la basura");
    expect(await device.next()).toEqual({ type: "announce", id: "n1", text: "Recordatorio: sacar la basura" });
    expect(await device.next()).toEqual({ type: "state", state: "speaking" });
    await started;
    expect(server.canAnnounce()).toBe(false);

    device.send({ type: "cancel" });
    expect(await done).toBe(1);
    expect(types(await device.until("audio_stop"))).toEqual(["audio_start", "binary", "audio_stop"]);
    expect(await device.next()).toEqual({ type: "state", state: "idle" });
    expect(server.canAnnounce()).toBe(true);
    device.close();
  });
});
