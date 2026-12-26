import { afterEach, describe, expect, it, vi } from "vitest";
import { createVoiceServer, type VoiceServer } from "../src/server.js";

import { PORT, TestClient } from "./client.js";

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

  it("acepta el token propio de un dispositivo registrado y usa su id", async () => {
    const verifyDeviceToken = vi.fn(async (token: string) => (token === "spd_living" ? { id: "dev_living" } : undefined));
    server = createVoiceServer({ port: PORT, authToken: "secret", verifyDeviceToken });
    await server.start();

    const client = await TestClient.connect();
    client.send({ type: "auth", token: "spd_living", deviceId: "otro-id", firmware: "1.2.0" });
    expect((await client.next()).type).toBe("auth_ok");
    expect(verifyDeviceToken).toHaveBeenCalledWith("spd_living", "1.2.0");
    const [ws] = [...(server as unknown as { sessions: Map<unknown, unknown> }).sessions.keys()];
    expect(server.getSession(ws as never)?.deviceId).toBe("dev_living");
    client.close();

    const revoked = await TestClient.connect();
    revoked.send({ type: "auth", token: "spd_revocado", deviceId: "x" });
    expect((await revoked.next()).type).toBe("auth_error");
    revoked.close();
  });

  it("un dispositivo registrado ve la cola y aprueba con el botón; el token compartido no", async () => {
    const action = { id: "act_1", type: "publish_post", summary: "una publicación: Hola", payloadHash: "h1" };
    let pending = true;
    const approvals = {
      next: vi.fn(async () => (pending ? { count: 1, action } : { count: 0, action: null })),
      decide: vi.fn(async () => {
        pending = false;
        return "approved" as const;
      }),
    };
    const verifyDeviceToken = vi.fn(async (token: string) => (token === "spd_living" ? { id: "dev_living" } : undefined));
    server = createVoiceServer({ port: PORT, authToken: "secret", verifyDeviceToken, approvals });
    await server.start();

    const device = await TestClient.connect();
    device.send({ type: "auth", token: "spd_living", deviceId: "x", protocol: 1 });
    const first = await device.until("pending");
    expect(first.at(-1)).toMatchObject({ type: "pending", count: 1, action });
    // La primera vez que la ve libre, la dice en voz alta antes de que se apriete el botón.
    const spoken = await device.until("announce");
    expect(String(spoken.at(-1)?.text)).toContain("Hola");

    device.send({ type: "decide_pending", id: "act_1", decision: "approve", payloadHash: "h1" });
    const result = await device.until("pending_result");
    expect(result.at(-1)).toMatchObject({ id: "act_1", status: "approved" });
    expect(approvals.decide).toHaveBeenCalledWith("act_1", "approve", "h1", "dev_living");
    expect((await device.until("pending")).at(-1)).toMatchObject({ count: 0, action: null });
    device.close();

    const shared = await TestClient.connect();
    shared.send({ type: "auth", token: "secret", deviceId: "esp32", protocol: 1 });
    await shared.until("auth_ok");
    shared.send({ type: "decide_pending", id: "act_1", decision: "approve", payloadHash: "h1" });
    expect((await shared.until("error")).at(-1)).toMatchObject({ code: "NOT_ALLOWED" });
    expect(approvals.decide).toHaveBeenCalledTimes(1);
    shared.close();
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

  it("no aprueba lo que el equipo no terminó de decir, ni un texto editado después", async () => {
    let action = { id: "act_1", type: "publish_post", summary: "una publicación: VIEJO", payloadHash: "h1" };
    const approvals = {
      next: vi.fn(async () => ({ count: 1, action })),
      decide: vi.fn(async () => "approved" as const),
    };
    server = createVoiceServer({
      port: PORT,
      authToken: "secret",
      verifyDeviceToken: async () => ({ id: "dev" }),
      approvals,
      // Medio segundo de audio por frase.
      speak: async (_text, _session, { onChunk }) => onChunk({ pcm: Buffer.alloc(16000, 1), sampleRate: 16000 }),
    });
    await server.start();
    const device = await TestClient.connect();
    const press = (payloadHash: string) => device.send({ type: "decide_pending", id: "act_1", decision: "approve", payloadHash });
    device.send({ type: "auth", token: "spd", deviceId: "x", protocol: 1 });
    expect((await device.until("announce")).at(-1)?.text).toContain("VIEJO");
    await device.until("audio_start");

    // Se edita mientras suena el texto viejo: el equipo recibe el hash nuevo sin haberlo oído.
    action = { ...action, summary: "una publicación: NUEVO", payloadHash: "h2" };
    await server.refreshPending();
    expect((await device.until("pending")).at(-1)).toMatchObject({ action: { payloadHash: "h2" } });
    press("h2");
    // El equipo olvida la acción al apretar: se le manda de nuevo y se le dice desde el principio.
    expect((await device.until("error")).at(-1)).toMatchObject({ code: "NOT_HEARD" });
    expect((await device.until("pending")).at(-1)).toMatchObject({ action: { payloadHash: "h2" } });
    expect((await device.until("announce")).at(-1)?.text).toContain("NUEVO");

    // Apretar antes de que termine tampoco vale.
    await device.until("audio_start");
    press("h2");
    expect((await device.until("error")).at(-1)).toMatchObject({ code: "NOT_HEARD" });
    expect(approvals.decide).not.toHaveBeenCalled();
    await device.until("announce");
    await vi.waitFor(() => expect(server.canAnnounce()).toBe(true), { timeout: 5000 });
    press("h2");
    expect((await device.until("pending_result")).at(-1)).toMatchObject({ status: "approved" });
    device.close();
  });

  it("dice qué pasa al aprobar y después cuenta el resultado en el mismo equipo, una vez", async () => {
    const action = { id: "act_1", type: "publish_post", summary: "una publicación: Hola", payloadHash: "h1" };
    let pending = true;
    let results: { id: string; status: "executed"; text: string }[] = [];
    const approvals = {
      next: vi.fn(async () => (pending ? { count: 1, action } : { count: 0, action: null })),
      decide: vi.fn(async () => {
        pending = false;
        return "approved" as const;
      }),
      outcomes: vi.fn(async (deviceId: string) => (deviceId === "dev_living" ? results : [])),
      reported: vi.fn(async () => {
        results = [];
      }),
    };
    server = createVoiceServer({
      port: PORT,
      authToken: "secret",
      verifyDeviceToken: async (token: string) => ({ id: token === "spd_living" ? "dev_living" : "dev_cocina" }),
      approvals,
    });
    await server.start();
    const other = await TestClient.connect();
    other.send({ type: "auth", token: "spd_cocina", deviceId: "x", protocol: 1 });
    await other.until("announce");
    const device = await TestClient.connect();
    device.send({ type: "auth", token: "spd_living", deviceId: "x", protocol: 1 });
    expect((await device.until("announce")).at(-1)?.text).toBe(
      "Para aprobar, una publicación: Hola. Mantené apretado Aprobar para aprobarla y publicarla ahora, o Rechazar para descartarla.",
    );
    device.send({ type: "decide_pending", id: "act_1", decision: "approve", payloadHash: "h1" });
    expect((await device.until("pending_result")).at(-1)).toMatchObject({ status: "approved" });
    await vi.waitFor(() => expect(server.canAnnounce()).toBe(true));

    results = [{ id: "act_1", status: "executed", text: "Listo: se publicó en LinkedIn." }];
    await vi.waitFor(async () => {
      await server.refreshOutcomes();
      expect(approvals.reported).toHaveBeenCalledWith("act_1");
    });
    const messages = await device.until("announce");
    expect(messages.find((m) => m.type === "pending_result")).toMatchObject({ id: "act_1", status: "executed" });
    expect(messages.at(-1)).toMatchObject({ id: "result:act_1", text: "Listo: se publicó en LinkedIn." });
    await server.refreshOutcomes();
    expect(approvals.reported).toHaveBeenCalledTimes(1);
    device.close();
    other.close();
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

  it("transmite audio sintetizado después de la respuesta", async () => {
    const pcm = Buffer.from([7, 8, 9, 10]);
    server = createVoiceServer({
      port: PORT,
      authToken: "secret",
      processAudio: async () => "hola",
      respond: async () => "respuesta",
      speak: async (_text, _session, { onChunk }) => {
        onChunk({ pcm, sampleRate: 22050 });
      },
    });
    await server.start();

    const client = await TestClient.connect();
    client.send({ type: "auth", token: "secret", deviceId: "esp32-01" });
    await client.next();

    client.send({ type: "audio_start", sampleRate: 16000, format: "pcm16" });
    client.sendBinary(Buffer.alloc(100, 1));
    client.send({ type: "audio_end" });

    expect((await client.next()).type).toBe("transcription");
    expect((await client.next()).type).toBe("response_text");

    const start = await client.next();
    expect(start).toMatchObject({ type: "audio_start", sampleRate: 22050, format: "pcm16" });

    const audio = await client.next();
    expect(audio.type).toBe("binary");
    expect(audio.data?.equals(pcm)).toBe(true);

    expect((await client.next()).type).toBe("audio_end");
    client.close();
  });

  it("cancela el audio en curso cuando llega un nuevo audio_start", async () => {
    let observed: AbortSignal | undefined;
    server = createVoiceServer({
      port: PORT,
      authToken: "secret",
      processAudio: async () => "hola",
      respond: async () => "respuesta",
      speak: async (_text, _session, { signal, onChunk }) => {
        observed = signal;
        onChunk({ pcm: Buffer.from([1, 2]), sampleRate: 22050 });
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      },
    });
    await server.start();

    const client = await TestClient.connect();
    client.send({ type: "auth", token: "secret", deviceId: "esp32-01" });
    await client.next();

    client.send({ type: "audio_start", sampleRate: 16000, format: "pcm16" });
    client.sendBinary(Buffer.alloc(100, 1));
    client.send({ type: "audio_end" });

    expect((await client.next()).type).toBe("transcription");
    expect((await client.next()).type).toBe("response_text");
    expect((await client.next()).type).toBe("audio_start");
    expect((await client.next()).type).toBe("binary");

    client.send({ type: "audio_start", sampleRate: 16000, format: "pcm16" });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(observed?.aborted).toBe(true);

    client.send({ type: "ping" });
    expect((await client.next()).type).toBe("pong");
    client.close();
  });

  /** Autentica y deja la sesión lista para mandar audio. */
  async function authed(origin?: string): Promise<TestClient> {
    const client = await TestClient.connect(origin);
    client.send({ type: "auth", token: "secret", deviceId: "esp32-01" });
    expect((await client.next()).type).toBe("auth_ok");
    return client;
  }

  function sendTurn(client: TestClient): void {
    client.send({ type: "audio_start", sampleRate: 16000, format: "pcm16" });
    client.sendBinary(Buffer.alloc(100, 1));
    client.send({ type: "audio_end" });
  }

  it("barge-in cancela la llamada al LLM en curso y no envía su respuesta", async () => {
    let llmSignal: AbortSignal | undefined;
    let calls = 0;
    server = createVoiceServer({
      port: PORT,
      authToken: "secret",
      processAudio: async () => "hola",
      respond: async (_text, _session, { signal }) => {
        calls += 1;
        if (calls > 1) return "segunda respuesta";
        llmSignal = signal;
        return new Promise<string>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      },
    });
    await server.start();

    const client = await authed();
    sendTurn(client);
    expect((await client.next()).type).toBe("transcription");
    await vi.waitFor(() => expect(llmSignal).toBeDefined());

    sendTurn(client);
    await vi.waitFor(() => expect(llmSignal?.aborted).toBe(true));

    expect(await client.next()).toMatchObject({ type: "transcription" });
    expect(await client.next()).toEqual({ type: "response_text", text: "segunda respuesta" });
    client.close();
  });

  it("al desconectarse cancela el turno y libera la sesión", async () => {
    let llmSignal: AbortSignal | undefined;
    const ended: string[] = [];
    server = createVoiceServer({
      port: PORT,
      authToken: "secret",
      processAudio: async () => "hola",
      respond: async (_text, _session, { signal }) => {
        llmSignal = signal;
        return new Promise<string>(() => {});
      },
      onSessionEnd: (session) => ended.push(session.id),
    });
    await server.start();

    const client = await authed();
    sendTurn(client);
    await vi.waitFor(() => expect(llmSignal).toBeDefined());
    client.close();

    await vi.waitFor(() => expect(ended).toHaveLength(1));
    expect(llmSignal?.aborted).toBe(true);
    expect(server.connectionCount()).toBe(0);
  });

  it("rechaza opus con un error claro e ignora ese audio", async () => {
    let processed = 0;
    server = createVoiceServer({
      port: PORT,
      authToken: "secret",
      processAudio: async () => {
        processed += 1;
        return "x";
      },
    });
    await server.start();

    const client = await authed();
    client.send({ type: "audio_start", sampleRate: 16000, format: "opus" });
    expect(await client.next()).toMatchObject({ type: "error", code: "UNSUPPORTED_FORMAT" });

    client.sendBinary(Buffer.alloc(100, 1));
    client.send({ type: "audio_end" });
    expect(await client.next()).toMatchObject({ type: "error", code: "EMPTY_AUDIO" });
    expect(processed).toBe(0);
    client.close();
  });

  it("rechaza un sampleRate fuera de rango", async () => {
    server = createVoiceServer({ port: PORT, authToken: "secret" });
    await server.start();

    const client = await authed();
    client.send({ type: "audio_start", sampleRate: 1_000_000, format: "pcm16" });
    expect(await client.next()).toMatchObject({ type: "error", code: "INVALID_SAMPLE_RATE" });
    client.close();
  });

  it("no deja entrar a una página web ajena, sí a un origen permitido", async () => {
    server = createVoiceServer({ port: PORT, authToken: "secret", allowedOrigins: ["http://localhost:8090"] });
    await server.start();

    await expect(TestClient.connect("https://evil.example")).rejects.toThrow(/401/);

    const allowed = await authed("http://localhost:8090");
    allowed.send({ type: "ping" });
    expect((await allowed.next()).type).toBe("pong");
    allowed.close();
  });
});
