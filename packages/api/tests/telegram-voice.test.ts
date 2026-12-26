import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RespondInput } from "@social-pilot/assistant";
import { ActionService, createApprovalsStore, createAuditLog, FileQuotaStore, TRANSCRIBE_TICKET_SUBJECT, verifyAccessTicket } from "@social-pilot/core";

import { createTelegramAccessStore, createTelegramBot, decodeWithFfmpeg, localVoiceTranscriber, remoteVoiceTranscriber, VOICE_SAMPLE_RATE } from "@social-pilot/api";

/** Bot API falsa con getFile y descarga de archivos: nunca sale a internet. */
function fakeTelegram(filePath = "voice/file_1.oga") {
  const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
  const updates: unknown[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = url.split("/").pop() ?? "";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ url, method, body });
    const reply = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });
    if (url.includes("/file/bot")) return new Response(Buffer.from("OggS-falso"), { status: 200 });
    if (method === "getFile") return reply({ file_id: body.file_id, file_path: filePath, file_size: 10 });
    if (method === "sendMessage") return reply({ message_id: 1 });
    if (method === "getUpdates") return reply(updates.splice(0));
    return reply(true);
  }) as typeof fetch;
  return { fn, calls, updates, sent: () => calls.filter((c) => c.method === "sendMessage").map((c) => c.body.text) };
}

const voiceNote = (duration = 4) => ({
  update_id: 1,
  message: { message_id: 1, from: { id: 42, first_name: "Iván" }, chat: { id: 42, type: "private" }, voice: { file_id: "AwAC-1", duration, mime_type: "audio/ogg", file_size: 9000 } },
});

describe("notas de voz por Telegram", () => {
  let dir: string;
  let telegram: ReturnType<typeof fakeTelegram>;
  let respond: ReturnType<typeof vi.fn<(input: RespondInput) => Promise<{ conversationId: string; text: string; conversation: never }>>>;
  let logs: string[];

  function bot(voice?: { transcribe: (pcm: Buffer, rate: number) => Promise<string>; decode?: (audio: Buffer) => Promise<Buffer> }) {
    const approvalsStore = createApprovalsStore(dir);
    return createTelegramBot({
      config: { token: "123:abc", allowedChatIds: [], allowedUserIds: ["42"] },
      approvalsStore,
      service: new ActionService({ approvalsStore, auditLog: createAuditLog(dir), quotaStore: new FileQuotaStore(dir, {}, "America/Santiago") }),
      executor: { settle: () => Promise.reject(new Error("sin uso")) },
      storageDir: dir,
      fetchFn: telegram.fn,
      baseUrl: "https://telegram.test",
      log: (m) => logs.push(m),
      chat: {
        assistant: { respond: respond as never },
        conversations: { get: async () => null },
        access: createTelegramAccessStore({ storageDir: dir }),
        ready: async () => true,
        ...(voice ? { voice: localVoiceTranscriber(voice.transcribe, voice.decode) } : {}),
      },
    });
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "telegram-voice-"));
    telegram = fakeTelegram();
    logs = [];
    respond = vi.fn(async (input: RespondInput) => ({ conversationId: input.conversationId ?? "x", text: `Eco: ${input.text}`, conversation: undefined as never }));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("descarga la nota, la pasa a texto, muestra lo que entendió y contesta", async () => {
    const decode = vi.fn(async (audio: Buffer) => Buffer.concat([audio, Buffer.alloc(32)]));
    const transcribe = vi.fn(async () => " Anotá comprar pan ");
    const b = bot({ transcribe, decode });
    telegram.updates.push(voiceNote());
    expect(await b.pollOnce()).toEqual(["queued_voice"]);
    await b.idle();
    expect(telegram.calls.find((c) => c.method === "getFile")?.body).toEqual({ file_id: "AwAC-1" });
    expect(telegram.calls.some((c) => c.url === "https://telegram.test/file/bot123:abc/voice/file_1.oga")).toBe(true);
    expect(decode.mock.calls[0]?.[0].toString()).toBe("OggS-falso");
    expect(transcribe).toHaveBeenCalledWith(expect.any(Buffer), VOICE_SAMPLE_RATE, expect.anything());
    expect(respond.mock.calls[0]?.[0]).toMatchObject({ channel: "telegram", text: "Anotá comprar pan" });
    expect(telegram.sent()).toEqual(["Escuché: «Anotá comprar pan»", "Eco: Anotá comprar pan"]);
  });

  it("sin transcripción configurada contesta que solo lee texto", async () => {
    const b = bot();
    telegram.updates.push(voiceNote());
    expect(await b.pollOnce()).toEqual(["unsupported"]);
    expect(telegram.calls.some((c) => c.method === "getFile")).toBe(false);
  });

  it("no descarga una nota muy larga y avisa si no entendió", async () => {
    const transcribe = vi.fn(async () => "   ");
    const b = bot({ transcribe, decode: async (a) => a });
    telegram.updates.push(voiceNote(600));
    expect(await b.pollOnce()).toEqual(["too_long"]);
    expect(telegram.calls.some((c) => c.method === "getFile")).toBe(false);

    telegram.updates.push({ ...voiceNote(), update_id: 2 });
    await b.pollOnce();
    await b.idle();
    expect(telegram.sent().at(-1)).toContain("No entendí");
    expect(respond).not.toHaveBeenCalled();
  });

  it("no sigue una ruta de archivo rara que devuelva la API", async () => {
    telegram = fakeTelegram("../../etc/passwd");
    const transcribe = vi.fn(async () => "x");
    const b = bot({ transcribe, decode: async (a) => a });
    telegram.updates.push(voiceNote());
    await b.pollOnce();
    await b.idle();
    expect(telegram.calls.some((c) => c.url.includes("/file/bot"))).toBe(false);
    expect(transcribe).not.toHaveBeenCalled();
    expect(logs.join("\n")).toContain("ruta de archivo inválida");
    expect(logs.join("\n")).not.toContain("123:abc");
  });
});

describe("transcripción en el servidor de voz", () => {
  it("manda la nota con un pase corto, nunca el secreto, y devuelve el texto", async () => {
    let seen: { auth: string; body: Buffer } | undefined;
    const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
      seen = { auth: String((init?.headers as Record<string, string>).Authorization), body: Buffer.from(init?.body as Uint8Array) };
      return new Response(JSON.stringify({ text: "hola" }), { status: 200 });
    }) as typeof fetch;
    const t = remoteVoiceTranscriber({ url: "http://voice.test/transcribe", secret: async () => "secreto-compartido", fetchFn });
    expect(await t.transcribeNote(Buffer.from("OggS"))).toBe("hola");
    expect(seen?.body.toString()).toBe("OggS");
    expect(seen?.auth).not.toContain("secreto-compartido");
    expect(verifyAccessTicket("secreto-compartido", seen?.auth.replace("Bearer ", ""))?.sub).toBe(TRANSCRIBE_TICKET_SUBJECT);
  });

  it("un error del servidor de voz se dice sin detalles", async () => {
    const fetchFn = (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;
    const t = remoteVoiceTranscriber({ url: "http://voice.test/transcribe", secret: async () => "s", fetchFn });
    await expect(t.transcribeNote(Buffer.from("x"))).rejects.toThrow(/no pudo transcribir/);
  });
});

const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

describe.skipIf(!hasFfmpeg)("ffmpeg real", () => {
  it("pasa una nota OGG con Opus a PCM de 16 kHz mono", async () => {
    const made = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "libopus", "-f", "ogg", "pipe:1"], { maxBuffer: 1 << 20 });
    expect(made.status).toBe(0);
    const pcm = await decodeWithFfmpeg(made.stdout);
    // Un segundo a 16 kHz, 2 bytes por muestra (Opus agrega un poco de relleno).
    expect(pcm.length).toBeGreaterThan(VOICE_SAMPLE_RATE * 2 * 0.9);
    expect(pcm.length).toBeLessThan(VOICE_SAMPLE_RATE * 2 * 1.2);
    await expect(decodeWithFfmpeg(Buffer.from("no es audio"))).rejects.toThrow(/no pudo leer/);
  });
});
