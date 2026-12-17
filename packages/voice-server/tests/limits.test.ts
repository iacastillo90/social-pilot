import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import { Semaphore } from "../src/limit.js";
import { createVoiceServer, type VoiceServer } from "../src/server.js";
import { TestClient } from "./client.js";

// Puerto propio: los archivos de pruebas corren en paralelo.
const PORT = 18771;
const URL = `ws://127.0.0.1:${PORT}`;

async function eventually(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("la condición no se cumplió a tiempo");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function closed(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() })));
}

function rejected(url: string): Promise<number> {
  return new Promise((resolve) => {
    const socket = new WebSocket(url);
    socket.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    socket.on("open", () => resolve(101));
    socket.on("error", () => undefined);
  });
}

describe("Límites del servidor de voz", () => {
  let server: VoiceServer | undefined;

  afterEach(async () => {
    await server?.stop();
    server = undefined;
  });

  it("cierra la conexión que no se autentica a tiempo", async () => {
    server = createVoiceServer({ port: PORT, authToken: "secret", authTimeoutMs: 100 });
    await server.start();
    const client = await TestClient.connect(undefined, URL);
    const close = closed(client.ws);
    expect((await client.next()).type).toBe("auth_error");
    expect(await close).toEqual({ code: 4008, reason: "auth_timeout" });
    await eventually(() => server?.connectionCount() === 0);
  });

  it("no corta a quien se autenticó antes del plazo", async () => {
    server = createVoiceServer({ port: PORT, authToken: "secret", authTimeoutMs: 150 });
    await server.start();
    const client = await TestClient.connect(undefined, URL);
    client.send({ type: "auth", token: "secret", deviceId: "esp32" });
    expect((await client.next()).type).toBe("auth_ok");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    client.close();
  });

  it("rechaza un mensaje más grande que el máximo", async () => {
    server = createVoiceServer({ port: PORT, authToken: "secret", maxMessageBytes: 1024 });
    await server.start();
    const client = await TestClient.connect(undefined, URL);
    const close = closed(client.ws);
    client.sendBinary(Buffer.alloc(4096));
    expect((await close).code).toBe(1009);
  });

  it("rechaza conexiones nuevas cuando llega al tope", async () => {
    server = createVoiceServer({ port: PORT, authToken: "secret", maxSessions: 1 });
    await server.start();
    const first = await TestClient.connect(undefined, URL);
    expect(await rejected(URL)).toBe(503);
    first.close();
  });

  it("desconecta a quien no responde el ping", async () => {
    server = createVoiceServer({ port: PORT, authToken: "secret", heartbeatMs: 50 });
    await server.start();
    const client = await TestClient.connect(undefined, URL);
    client.send({ type: "auth", token: "secret", deviceId: "esp32" });
    expect((await client.next()).type).toBe("auth_ok");
    // Un cliente que deja de responder: se apaga la respuesta automática al ping.
    (client.ws as unknown as { _receiver: { removeAllListeners: (e: string) => void } })._receiver.removeAllListeners("ping");
    const close = closed(client.ws);
    await close;
    await eventually(() => server?.connectionCount() === 0);
  });

  it("transcribe de a una frase por vez cuando el tope es 1", async () => {
    let running = 0;
    let peak = 0;
    server = createVoiceServer({
      port: PORT,
      authToken: "secret",
      maxConcurrentTranscriptions: 1,
      processAudio: async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 50));
        running -= 1;
        return "hola";
      },
      respond: async () => "ok",
    });
    await server.start();
    const clients = await Promise.all([TestClient.connect(undefined, URL), TestClient.connect(undefined, URL)]);
    for (const [i, client] of clients.entries()) {
      client.send({ type: "auth", token: "secret", deviceId: `esp-${i}` });
      await client.until("auth_ok");
      client.send({ type: "audio_start", format: "pcm16", sampleRate: 16000 });
      client.sendBinary(Buffer.alloc(3200));
    }
    for (const client of clients) client.send({ type: "audio_end" });
    for (const client of clients) await client.until("transcription");
    expect(peak).toBe(1);
    for (const client of clients) client.close();
  });
});

describe("Semaphore", () => {
  it("deja correr hasta el máximo y encola el resto", async () => {
    const limit = new Semaphore(2);
    const release: Array<() => void> = [];
    const tasks = [0, 1, 2].map(() => limit.run(() => new Promise<void>((resolve) => release.push(resolve))));
    await Promise.resolve();
    expect(limit.running).toBe(2);
    expect(limit.queued).toBe(1);
    release.shift()?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(limit.running).toBe(2);
    expect(limit.queued).toBe(0);
    release.forEach((fn) => fn());
    await new Promise((resolve) => setTimeout(resolve, 0));
    release.forEach((fn) => fn());
    await Promise.all(tasks);
    expect(limit.running).toBe(0);
  });

  it("saca de la cola una tarea abortada sin ocupar lugar", async () => {
    const limit = new Semaphore(1);
    let free!: () => void;
    const first = limit.run(() => new Promise<void>((resolve) => (free = resolve)));
    const controller = new AbortController();
    const second = limit.run(async () => "no corre", controller.signal);
    controller.abort(new Error("cancelada"));
    await expect(second).rejects.toThrow("cancelada");
    expect(limit.queued).toBe(0);
    free();
    await first;
    expect(await limit.run(async () => "corre")).toBe("corre");
  });
});
