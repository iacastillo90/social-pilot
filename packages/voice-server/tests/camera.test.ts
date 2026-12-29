import { afterEach, describe, expect, it, vi } from "vitest";

import { matchCameraIntent } from "../src/camera-intents.js";
import { createVoiceServer, type RespondOptions, type VoiceServer, type VoiceServerConfig } from "../src/server.js";
import { TestClient } from "./client.js";

const PORT = 18793;
const URL = `ws://127.0.0.1:${PORT}`;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]).toString("base64");

describe("matchCameraIntent", () => {
  it.each([
    ["Mira esto, ¿qué es?", "look"],
    ["Oye, mira esto y dime qué es", "look"],
    ["¿Puedes mirar esto?", "look"],
    ["¿Qué es esto?", "look"],
    ["¿Qué es esto que tengo aquí?", "look"],
    ["Hola, ¿qué ves?", "look"],
    ["¿Qué tengo en la mano?", "look"],
    ["Sácame una foto.", "look"],
    ["Por favor, usa la cámara", "look"],
    ["Léeme esto por favor", "look"],
    ["Dime qué dice aquí", "look"],
    ["Activa el saludo", "greeting_on"],
    ["¿Podrías activar el reconocimiento facial?", "greeting_on"],
    ["Quiero que me saludes cuando me veas", "greeting_on"],
    ["Apaga la cámara", "greeting_off"],
    ["desactiva el saludo por cara", "greeting_off"],
    ["Deja de saludarme", "greeting_off"],
    ["No me saludes más", "greeting_off"],
    ["Activa el saludo. No, apaga la cámara.", "greeting_off"],
  ])("%s", (text, intent) => {
    expect(matchCameraIntent(text)).toBe(intent);
  });

  it.each([
    "Mira, esto no funciona",
    "mira esto no funciona",
    "No mires esto",
    "no me saques una foto",
    "¿Qué es esto de los cupos?",
    "¿Qué es una cámara réflex?",
    "Publica una foto en Instagram",
    "Escribe un saludo para mi equipo",
    "Activa el recordatorio de las nueve",
    "Mira mi agenda de mañana",
    "Ana me dijo que mira esto",
    "",
  ])("sigue de largo: %j", (text) => {
    expect(matchCameraIntent(text)).toBeUndefined();
  });
});

describe("VoiceServer: cámara pedida hablando", () => {
  let server: VoiceServer | undefined;

  afterEach(async () => {
    await server?.stop();
    server = undefined;
  });

  async function start(heard: string, config: Partial<VoiceServerConfig> = {}, capabilities: string[] = ["camera"]) {
    const respond = vi.fn(async (_text: string, _session: unknown, _options: RespondOptions) => "Es una taza.");
    server = createVoiceServer({ port: PORT, authToken: "secret", verifyTicket: (t) => t === "pase", processAudio: async () => heard, respond, ...config });
    await server.start();
    const client = await TestClient.connect(undefined, URL);
    client.send({ type: "auth", token: "pase", deviceId: "dashboard", protocol: 1, capabilities });
    await client.until("state");
    const talk = () => {
      client.send({ type: "audio_start", sampleRate: 16000, format: "pcm16" });
      client.sendBinary(Buffer.alloc(3200, 1));
      client.send({ type: "audio_end" });
    };
    talk();
    return { client, respond, talk };
  }

  it("pide la foto, la pasa al asistente y no le da la cámara como herramienta", async () => {
    const { client, respond } = await start("Mira esto, ¿qué es?");
    const command = (await client.until("device_command")).at(-1);
    expect(command).toMatchObject({ name: "take_photo" });
    expect(respond).not.toHaveBeenCalled();
    client.send({ type: "device_result", id: command?.id, ok: true, result: { photo: JPEG } });
    expect((await client.until("response_text")).at(-1)?.text).toBe("Es una taza.");
    expect(respond.mock.calls[0]?.[0]).toBe("Mira esto, ¿qué es?");
    expect(respond.mock.calls[0]?.[2].images).toEqual([{ mime: "image/jpeg", data: JPEG }]);
    expect(respond.mock.calls[0]?.[2].tools).toBeUndefined();
    client.close();
  });

  it("si la cámara falla o manda otra cosa, lo dice y no inventa una respuesta", async () => {
    const { client, respond, talk } = await start("mira esto");
    const failed = (await client.until("device_command")).at(-1);
    client.send({ type: "device_result", id: failed?.id, ok: false, error: "No se encontró ninguna cámara." });
    expect((await client.until("response_text")).at(-1)?.text).toBe("No pude usar la cámara. No se encontró ninguna cámara.");
    talk();
    const wrong = (await client.until("device_command")).at(-1);
    client.send({ type: "device_result", id: wrong?.id, ok: true, result: { photo: Buffer.from("<svg/>").toString("base64") } });
    expect((await client.until("response_text")).at(-1)?.text).toMatch(/no llegó bien/);
    expect(respond).not.toHaveBeenCalled();
    client.close();
  });

  it("enciende y apaga el saludo sin pasar por el modelo ni crear una conversación", async () => {
    const { client, respond } = await start("Activa el saludo");
    const before = await client.until("device_command");
    expect(before.at(-1)).toMatchObject({ name: "set_face_greeting", args: { on: true } });
    client.send({ type: "device_result", id: before.at(-1)?.id, ok: true });
    const after = await client.until("response_text");
    expect(after.at(-1)?.text).toMatch(/te voy a saludar/);
    expect([...before, ...after].some((m) => m.type === "conversation")).toBe(false);
    expect(respond).not.toHaveBeenCalled();
    client.close();
  });

  it("sin cámara declarada, o con un permiso pendiente, responde el asistente", async () => {
    const { client, respond } = await start("mira esto", {}, ["volume"]);
    expect((await client.until("response_text")).some((m) => m.type === "device_command")).toBe(false);
    expect(respond).toHaveBeenCalledOnce();
    client.close();
    await server?.stop();

    const asks = vi.fn(async (_t: string, _s: unknown, o: RespondOptions) => {
      o.onEvent?.({ type: "confirmation_required", id: "c", tool: "note_delete", args: {} });
      return "¿La borro?";
    });
    const pending = await start("borra la nota", { respond: asks, processAudio: async () => (asks.mock.calls.length ? "mira esto" : "borra la nota") });
    await pending.client.until("metrics");
    pending.talk();
    expect((await pending.client.until("response_text")).some((m) => m.type === "device_command")).toBe(false);
    pending.client.close();
  });
});
