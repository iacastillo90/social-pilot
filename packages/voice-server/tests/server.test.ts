import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createVoiceServer, type VoiceServer } from "../src/server.js";

const PORT = 18765;
const URL = `ws://127.0.0.1:${PORT}`;

type Msg = { type: string; [k: string]: unknown };

/** Cliente de prueba con cola de mensajes para evitar condiciones de carrera. */
class TestClient {
  readonly ws: WebSocket;
  private queue: Msg[] = [];
  private waiting: Array<{ resolve: (msg: Msg) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on("message", (data) => {
      const msg = JSON.parse(data.toString()) as Msg;
      const waiter = this.waiting.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(msg);
      } else {
        this.queue.push(msg);
      }
    });
  }

  static async connect(): Promise<TestClient> {
    const ws = await new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(URL);
      socket.on("open", () => resolve(socket));
      socket.on("error", reject);
    });
    return new TestClient(ws);
  }

  send(msg: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(msg));
  }

  sendBinary(data: Buffer): void {
    this.ws.send(data);
  }

  next(timeoutMs = 5000): Promise<Msg> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout esperando mensaje")), timeoutMs);
      this.waiting.push({ resolve, reject, timer });
    });
  }

  close(): void {
    this.ws.close();
  }
}

describe("VoiceServer (protocolo ESP32-S3)", () => {
  let server: VoiceServer;

  afterEach(async () => {
    if (server) await server.stop();
  });

  it("autentica con token válido y responde auth_ok", async () => {
    server = createVoiceServer({ port: PORT, authToken: "secret" });
    await server.start();

    const client = await TestClient.connect();
    client.send({ type: "auth", token: "secret", deviceId: "esp32-01" });

    const msg = await client.next();
    expect(msg.type).toBe("auth_ok");
    expect(msg.sessionId).toBeTruthy();
    client.close();
  });

  it("rechaza token inválido con auth_error", async () => {
    server = createVoiceServer({ port: PORT, authToken: "secret" });
    await server.start();

    const client = await TestClient.connect();
    client.send({ type: "auth", token: "wrong", deviceId: "esp32-01" });

    const msg = await client.next();
    expect(msg.type).toBe("auth_error");
    client.close();
  });

  it("flujo completo: wake word → audio → transcripción → respuesta", async () => {
    const fakeAudio = Buffer.alloc(3200, 1);
    server = createVoiceServer({
      port: PORT,
      authToken: "secret",
      processAudio: async (audio) => `audio recibido: ${audio.length} bytes`,
      respond: async (text) => `respuesta para: ${text}`,
    });
    await server.start();

    const client = await TestClient.connect();
    client.send({ type: "auth", token: "secret", deviceId: "esp32-01" });
    await client.next(); // auth_ok

    client.send({ type: "wake_word_detected", model: "hey_jarvis" });
    expect((await client.next()).type).toBe("ready");

    client.send({ type: "audio_start", sampleRate: 16000, format: "pcm16" });
    client.sendBinary(fakeAudio);
    client.send({ type: "audio_end" });

    const transcription = await client.next();
    expect(transcription.type).toBe("transcription");
    expect(transcription.text).toBe(`audio recibido: ${fakeAudio.length} bytes`);

    const response = await client.next();
    expect(response.type).toBe("response_text");
    expect(response.text).toBe(`respuesta para: audio recibido: ${fakeAudio.length} bytes`);
    client.close();
  });

  it("responde pong a ping", async () => {
    server = createVoiceServer({ port: PORT, authToken: "secret" });
    await server.start();

    const client = await TestClient.connect();
    client.send({ type: "auth", token: "secret", deviceId: "esp32-01" });
    await client.next();

    client.send({ type: "ping" });
    const msg = await client.next();
    expect(msg.type).toBe("pong");
    client.close();
  });

  it("ignora audio sin autenticar y no responde transcripción", async () => {
    server = createVoiceServer({ port: PORT });
    await server.start();

    const client = await TestClient.connect();
    client.sendBinary(Buffer.alloc(100));
    client.send({ type: "audio_end" });

    // El audio y audio_end sin auth son ignorados; el ping sí responde
    client.send({ type: "ping" });
    const msg = await client.next();
    expect(msg.type).toBe("pong");
    client.close();
  });

  it("rechaza JSON inválido con error", async () => {
    server = createVoiceServer({ port: PORT, authToken: "secret" });
    await server.start();

    const client = await TestClient.connect();
    client.send({ type: "auth", token: "secret", deviceId: "esp32-01" });
    await client.next();

    client.ws.send("esto no es json");
    const msg = await client.next();
    expect(msg.type).toBe("error");
    expect(msg.code).toBe("INVALID_JSON");
    client.close();
  });

  it("cuenta conexiones activas", async () => {
    server = createVoiceServer({ port: PORT });
    await server.start();

    expect(server.connectionCount()).toBe(0);
    const client = await TestClient.connect();
    expect(server.connectionCount()).toBe(1);
    client.close();
  });
});