import { afterEach, describe, expect, it, vi } from "vitest";

import { FILLER_PHRASES } from "../src/filler.js";
import { matchQuickIntent } from "../src/quick-intents.js";
import { createVoiceServer, type RespondOptions, type VoiceServer, type VoiceServerConfig } from "../src/server.js";
import { TestClient, type Msg } from "./client.js";
import { FakeClock } from "./clock.js";

const PORT = 18791;
const URL = `ws://127.0.0.1:${PORT}`;
const TTS_RATE = 16000;
/** 26/12/2026 15:04 en Santiago. */
const WALL = Date.parse("2026-12-26T18:04:00Z");

type Spoken = string[];

describe("VoiceServer: órdenes frecuentes sin LLM y frase de espera", () => {
  let server: VoiceServer | undefined;

  afterEach(async () => {
    await server?.stop();
    server = undefined;
  });

  async function start(heard: string, config: Partial<VoiceServerConfig> = {}): Promise<Spoken> {
    const spoken: Spoken = [];
    server = createVoiceServer({
      port: PORT,
      authToken: "secret",
      wallNow: () => WALL,
      quickIntents: { timeZone: "America/Santiago" },
      processAudio: async () => heard,
      speak: async (text, _session, { onChunk }) => {
        spoken.push(text);
        onChunk({ pcm: Buffer.alloc(320, 1), sampleRate: TTS_RATE });
      },
      ...config,
    });
    await server.start();
    return spoken;
  }

  async function device(capabilities: string[] = ["volume"]): Promise<TestClient> {
    const client = await TestClient.connect(undefined, URL);
    client.send({ type: "auth", token: "secret", deviceId: "esp32-01", protocol: 1, capabilities });
    await client.until("state");
    return client;
  }

  function pushToTalk(client: TestClient): void {
    client.send({ type: "audio_start", sampleRate: 16000, format: "pcm16" });
    client.sendBinary(Buffer.alloc(3200, 1));
    client.send({ type: "audio_end" });
  }

  const text = (msgs: Msg[], type: string): unknown => msgs.find((m) => m.type === type)?.text;

  it("la hora y la fecha salen sin llamar al modelo, en la zona de la persona", async () => {
    const respond = vi.fn(async () => "del modelo");
    const spoken = await start("¿Qué hora es?", { respond });
    const client = await device();
    pushToTalk(client);
    const msgs = await client.until("metrics");
    expect(text(msgs, "transcription")).toBe("¿Qué hora es?");
    expect(text(msgs, "response_text")).toBe("Son las 15:04.");
    expect(msgs.some((m) => m.type === "audio_start")).toBe(true);
    expect(spoken).toEqual(["Son las 15:04."]);
    expect(respond).not.toHaveBeenCalled();
    client.close();
  });

  it("'volumen al 30' usa la herramienta del equipo, por el mismo camino que el modelo", async () => {
    const respond = vi.fn(async () => "del modelo");
    await start("Volumen al 30.", { respond });
    const client = await device();
    pushToTalk(client);
    const command = (await client.until("device_command")).at(-1);
    expect(command).toMatchObject({ name: "set_volume", args: { level: 30 } });
    client.send({ type: "device_result", id: command?.id, ok: true, result: { volume: 30 } });
    expect(text(await client.until("response_text"), "response_text")).toBe("Volumen al 30.");
    expect(respond).not.toHaveBeenCalled();
    client.close();
  });

  it("'sube el volumen' lee el actual y sube un paso, sin pasar de 100", async () => {
    await start("sube el volumen", { respond: async () => "del modelo" });
    const client = await device();
    pushToTalk(client);
    const status = (await client.until("device_command")).at(-1);
    expect(status).toMatchObject({ name: "status" });
    client.send({ type: "device_result", id: status?.id, ok: true, result: { volume: 90 } });
    const set = (await client.until("device_command")).at(-1);
    expect(set).toMatchObject({ name: "set_volume", args: { level: 100 } });
    client.send({ type: "device_result", id: set?.id, ok: true, result: { volume: 100 } });
    expect(text(await client.until("response_text"), "response_text")).toBe("Volumen al máximo.");
    client.close();
  });

  it("si el equipo falla al cambiar el volumen, lo dice", async () => {
    await start("silencio", { respond: async () => "del modelo" });
    const client = await device();
    pushToTalk(client);
    const set = (await client.until("device_command")).at(-1);
    expect(set).toMatchObject({ name: "set_volume", args: { level: 0 } });
    client.send({ type: "device_result", id: set?.id, ok: false, error: "parlante ocupado" });
    expect(text(await client.until("response_text"), "response_text")).toBe("No pude cambiar el volumen: parlante ocupado");
    client.close();
  });

  it("sin volumen en el equipo (o desde el dashboard), el volumen lo atiende el modelo", async () => {
    const respond = vi.fn(async () => "del modelo");
    await start("sube el volumen", { respond });
    const client = await device([]);
    pushToTalk(client);
    expect(text(await client.until("response_text"), "response_text")).toBe("del modelo");
    expect(respond).toHaveBeenCalledOnce();
    client.close();
  });

  it("con una confirmación abierta, 'cancela' llega al asistente en vez de quedar en el atajo", async () => {
    const heard = ["Borra la tarea del banco", "Cancela.", "Cancela."];
    const respond = vi.fn(async (text: string, _session: unknown, options: RespondOptions) => {
      if (text.startsWith("Borra")) options.onEvent?.({ type: "confirmation_required", id: "c1", tool: "task_delete", args: {} });
      return text.startsWith("Borra") ? "¿La borro?" : "Listo, no la borro.";
    });
    await start("", { respond, processAudio: async () => heard.shift() ?? "" });
    const client = await device();
    pushToTalk(client);
    await client.until("metrics");
    pushToTalk(client);
    expect(text(await client.until("response_text"), "response_text")).toBe("Listo, no la borro.");
    await client.until("metrics");
    expect(respond.mock.calls.map(([t]) => t)).toEqual(["Borra la tarea del banco", "Cancela."]);
    // Ya resuelta, "cancela" vuelve a ser el atajo.
    pushToTalk(client);
    await client.until("transcription");
    client.send({ type: "ping" });
    await client.until("pong");
    expect(respond).toHaveBeenCalledTimes(2);
    client.close();
  });

  it("'cállate' no responde nada ni llama al modelo, y vuelve a escuchar", async () => {
    const respond = vi.fn(async () => "del modelo");
    const spoken = await start("¡Cállate!", { respond });
    const client = await device();
    pushToTalk(client);
    const msgs = await client.until("transcription");
    msgs.push(...(await client.until("state")));
    expect(msgs.at(-1)).toMatchObject({ type: "state", state: "idle" });
    client.send({ type: "ping" });
    const rest = await client.until("pong");
    expect([...msgs, ...rest].some((m) => m.type === "response_text" || m.type === "audio_start")).toBe(false);
    expect(respond).not.toHaveBeenCalled();
    expect(spoken).toEqual([]);
    client.close();
  });

  it("'para' mientras habla: se corta con la interrupción de siempre y no se llama al modelo otra vez", async () => {
    const heard = ["cuéntame un cuento", "para"];
    const respond = vi.fn(async () => "Había una vez un cuento muy largo.");
    await start("", {
      respond,
      processAudio: async () => heard.shift() ?? "",
      // Cinco segundos de audio: sigue sonando cuando la persona habla encima.
      speak: async (_text, _session, { onChunk }) => onChunk({ pcm: Buffer.alloc(TTS_RATE * 2 * 5, 1), sampleRate: TTS_RATE }),
    });
    const client = await device();
    pushToTalk(client);
    await client.until("audio_start");
    pushToTalk(client);
    const after = await client.until("transcription");
    expect(after.map((m) => m.type)).toContain("audio_stop");
    expect(after.at(-1)?.text).toBe("para");
    const rest = await client.until("state");
    client.send({ type: "ping" });
    rest.push(...(await client.until("pong")));
    expect(rest.some((m) => m.type === "response_text" || m.type === "audio_start")).toBe(false);
    expect(respond).toHaveBeenCalledOnce();
    client.close();
  });

  it.each([
    ["apagado", "¿Qué hora es?", { quickIntents: undefined }],
    ["una frase dudosa", "para qué sirve el volumen", {}],
    ["algo que va a la cola de aprobación", "publica en LinkedIn que hoy es viernes", {}],
  ])("%s: responde el modelo como siempre", async (_name, heard, config) => {
    const respond = vi.fn(async () => "del modelo");
    await start(heard, { respond, ...config });
    const client = await device();
    pushToTalk(client);
    expect(text(await client.until("response_text"), "response_text")).toBe("del modelo");
    expect(respond).toHaveBeenCalledOnce();
    client.close();
  });

  describe("frase de espera (reloj simulado)", () => {
    function sleep(clock: FakeClock, ms: number): Promise<void> {
      return new Promise((resolve) => clock.setTimeout(resolve, ms));
    }

    /** Un modelo que llama a una herramienta que tarda 2 s y después contesta. */
    function slowTool(clock: FakeClock, textFirst = false) {
      return async (_text: string, _session: unknown, { onEvent, onText }: RespondOptions): Promise<string> => {
        if (textFirst) onText?.("Busco tu agenda. ");
        onEvent?.({ type: "tool_call", id: "t1", tool: "calendar_list", args: {} } as never);
        await sleep(clock, 2000);
        onEvent?.({ type: "tool_result", id: "t1", tool: "calendar_list", result: "[]" } as never);
        onText?.("No tienes nada hoy.");
        return textFirst ? "Busco tu agenda. No tienes nada hoy." : "No tienes nada hoy.";
      };
    }

    async function run(clock: FakeClock, client: TestClient): Promise<Msg[]> {
      pushToTalk(client);
      const msgs: Msg[] = [];
      for (let i = 0; i < 60; i++) {
        await clock.advance(50);
        client.send({ type: "ping" });
        msgs.push(...(await client.until("pong")));
      }
      return msgs;
    }

    it("a los 700 ms de una herramienta sin nada dicho suena una vez, y no queda como respuesta", async () => {
      const clock = new FakeClock();
      const spoken = await start("qué tengo hoy", { clock, respond: slowTool(clock), workingFiller: { delayMs: 700 } });
      const client = await device();
      const msgs = await run(clock, client);
      expect(spoken).toEqual([FILLER_PHRASES[0], "No tienes nada hoy."]);
      expect(text(msgs, "response_text")).toBe("No tienes nada hoy.");
      expect(msgs.filter((m) => m.type === "response_delta").map((m) => m.text)).toEqual(["No tienes nada hoy."]);
      expect(msgs.filter((m) => m.type === "audio_start")).toHaveLength(1);
      client.close();
    });

    it("no suena si la respuesta ya empezó, ni apagada", async () => {
      const clock = new FakeClock();
      let spoken = await start("qué tengo hoy", { clock, respond: slowTool(clock, true), workingFiller: { delayMs: 700 } });
      let client = await device();
      await run(clock, client);
      expect(spoken.join(" ")).toBe("Busco tu agenda. No tienes nada hoy.");
      expect(spoken.some((t) => (FILLER_PHRASES as readonly string[]).includes(t))).toBe(false);
      client.close();
      await server?.stop();

      spoken = await start("qué tengo hoy", { clock, respond: slowTool(clock) });
      client = await device();
      await run(clock, client);
      expect(spoken).toEqual(["No tienes nada hoy."]);
      client.close();
    });
  });

  /**
   * Medición simulada (reloj falso, no la placa ni un modelo real): STT y TTS
   * falsos de costo fijo, y un LLM falso que tarda 900 ms en su primera frase.
   * Muestra cuánto del primer audio se ahorra al no llamar al modelo.
   */
  it("medición simulada: primer audio con el atajo frente al camino con LLM", async () => {
    const TTS_MS = 150;
    const LLM_FIRST_SENTENCE_MS = 900;
    const results: Record<string, number | null> = {};
    for (const [label, heard] of [
      ["atajo", "¿Qué hora es?"],
      ["llm", "¿Qué hora es en Tokio?"],
    ] as const) {
      const clock = new FakeClock();
      const sleep = (ms: number): Promise<void> => new Promise((resolve) => clock.setTimeout(resolve, ms));
      await start(heard, {
        clock,
        respond: async (_t, _s, { onText }) => {
          await sleep(LLM_FIRST_SENTENCE_MS);
          onText?.("En Tokio son las 3:04 de la mañana.");
          return "En Tokio son las 3:04 de la mañana.";
        },
        speak: async (_text, _session, { onChunk }) => {
          await sleep(TTS_MS);
          onChunk({ pcm: Buffer.alloc(320, 1), sampleRate: TTS_RATE });
        },
      });
      const client = await device();
      pushToTalk(client);
      const msgs: Msg[] = [];
      for (let i = 0; i < 40 && !msgs.some((m) => m.type === "metrics"); i++) {
        await clock.advance(50);
        client.send({ type: "ping" });
        msgs.push(...(await client.until("pong")));
      }
      results[label] = (msgs.find((m) => m.type === "metrics")?.firstAudioMs as number | null | undefined) ?? null;
      client.close();
      await server?.stop();
      server = undefined;
    }

    // Costo real (no simulado) de reconocer la frase en esta máquina.
    const phrases = ["¿Qué hora es?", "sube el volumen", "para qué sirve esto", "publica en LinkedIn que hoy es viernes"];
    const rounds = 5000;
    const t0 = performance.now();
    for (let i = 0; i < rounds; i++) matchQuickIntent(phrases[i % phrases.length] as string);
    const matchUs = ((performance.now() - t0) * 1000) / rounds;

    process.stdout.write(
      `[medición simulada] primer audio: atajo ${results.atajo} ms, con LLM falso ${results.llm} ms ` +
        `(TTS falso ${TTS_MS} ms, LLM falso ${LLM_FIRST_SENTENCE_MS} ms a la primera frase); ` +
        `reconocer la frase: ${matchUs.toFixed(1)} µs por frase (medido)\n`,
    );
    expect(results.atajo).toBe(TTS_MS);
    expect(results.llm).toBe(LLM_FIRST_SENTENCE_MS + TTS_MS);
    expect(matchUs).toBeLessThan(1000);
  });
});
