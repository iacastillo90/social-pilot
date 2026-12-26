import { afterEach, describe, expect, it, vi } from "vitest";

import { createVoiceServer, TRANSCRIBE_MAX_BYTES, type VoiceServer } from "../src/server.js";
import { TestClient } from "./client.js";

const PORT = 18774;
const url = `http://127.0.0.1:${PORT}/transcribe`;

describe("POST /transcribe (notas de voz de la API)", () => {
  let server: VoiceServer | undefined;

  afterEach(async () => {
    await server?.stop();
    server = undefined;
  });

  const start = async (transcribeFile?: Parameters<typeof createVoiceServer>[0]["transcribeFile"]) => {
    server = createVoiceServer({ port: PORT, host: "127.0.0.1", authToken: "secret", ...(transcribeFile ? { transcribeFile } : {}) });
    await server.start();
  };

  it("con el pase correcto transcribe la nota y no guarda nada", async () => {
    const run = vi.fn(async (audio: Buffer) => `oí ${audio.length} bytes`);
    await start({ authorize: (b) => b === "pase-bueno", run });
    const res = await fetch(url, { method: "POST", headers: { Authorization: "Bearer pase-bueno", "Content-Type": "audio/ogg" }, body: Buffer.from("OggS1234") });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: "oí 8 bytes" });
  });

  it("sin pase, con otro pase, vacío o muy grande no transcribe", async () => {
    const run = vi.fn(async () => "x");
    await start({ authorize: (b) => b === "pase-bueno", run });
    expect((await fetch(url, { method: "POST", body: "a" })).status).toBe(401);
    expect((await fetch(url, { method: "POST", headers: { Authorization: "Bearer otro" }, body: "a" })).status).toBe(401);
    expect((await fetch(url, { method: "POST", headers: { Authorization: "Bearer pase-bueno" }, body: "" })).status).toBe(400);
    const big = Buffer.alloc(TRANSCRIBE_MAX_BYTES + 1);
    expect((await fetch(url, { method: "POST", headers: { Authorization: "Bearer pase-bueno" }, body: big })).status).toBe(413);
    expect((await fetch(url, { headers: { Authorization: "Bearer pase-bueno" } })).status).toBe(405);
    expect(run).not.toHaveBeenCalled();
  });

  it("apagado si no se configuró, y el WebSocket sigue andando en el mismo puerto", async () => {
    await start();
    expect((await fetch(url, { method: "POST", headers: { Authorization: "Bearer secret" }, body: "a" })).status).toBe(426);
    const client = await TestClient.connect(undefined, `ws://127.0.0.1:${PORT}`);
    client.send({ type: "auth", token: "secret", deviceId: "esp-1" });
    const seen = await client.until("auth_ok");
    expect(seen.at(-1)?.type).toBe("auth_ok");
    client.close();
  });

  it("si la transcripción falla responde 500 sin contar el detalle", async () => {
    await start({ authorize: () => true, run: async () => Promise.reject(new Error("whisper roto en /opt/secreto")) });
    const res = await fetch(url, { method: "POST", headers: { Authorization: "Bearer x" }, body: "a" });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("secreto");
  });
});
