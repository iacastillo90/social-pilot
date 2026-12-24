import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "@social-pilot/core";

import {
  createSpeechToText,
  parseWhisperServerJson,
  WhisperCppSTT,
  WhisperServerSTT,
  type VoiceBackendConfig,
  type WhisperServerSTTOptions,
} from "../src/index.js";

const FAKE_SERVER = fileURLToPath(new URL("./fixtures/fake-whisper-server.mjs", import.meta.url));
const PCM = Buffer.alloc(3200);

type FakeEvent = { event: string; pid?: number; host?: string; language?: string; wavBytes?: number; args?: string[] };

describe("WhisperServerSTT (whisper-server falso)", () => {
  let dir: string;
  let lines: string[];
  let config: VoiceBackendConfig["stt"];
  const engines: WhisperServerSTT[] = [];

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "whisper-server-test-"));
    lines = [];
    await behave({});
    config = {
      engine: "whisper-cpp",
      runner: "server",
      model: "base",
      language: "es-AR",
      modelPath: await write("model.bin", ""),
      serverBinaryPath: await script("whisper-server", `exec "${process.execPath}" "${FAKE_SERVER}" "${dir}" "$@"`),
      // Recibe -of <salida> y escribe <salida>.json, como el real.
      binaryPath: await script(
        "whisper-cli",
        `echo '{"event":"cli"}' >> "${dir}/events.log"
while [ $# -gt 0 ]; do [ "$1" = "-of" ] && out="$2"; shift; done
echo '{"transcription":[{"text":" desde la cli"}]}' > "$out.json"`,
      ),
    };
  });

  afterEach(async () => {
    await Promise.all(engines.splice(0).map((engine) => engine.cleanup()));
    vi.unstubAllEnvs();
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function write(name: string, content: string): Promise<string> {
    const file = path.join(dir, name);
    await fs.writeFile(file, content, "utf8");
    return file;
  }
  async function script(name: string, body: string): Promise<string> {
    const file = await write(name, `#!/bin/sh\n${body}\n`);
    await fs.chmod(file, 0o755);
    return file;
  }
  const behave = (behavior: Record<string, unknown>) => write("behavior.json", JSON.stringify(behavior));
  function events(name?: string): FakeEvent[] {
    let raw = "";
    try {
      raw = readFileSync(path.join(dir, "events.log"), "utf8");
    } catch {
      // Todavía no pasó nada.
    }
    const all = raw.split("\n").filter(Boolean).map((line) => JSON.parse(line) as FakeEvent);
    return name ? all.filter((item) => item.event === name) : all;
  }
  function build(options: Partial<WhisperServerSTTOptions> = {}): WhisperServerSTT {
    const logger = createLogger({ service: "test", level: "debug", write: (line) => lines.push(line) });
    const stt = new WhisperServerSTT({ config, logger, restartBaseMs: 10, ...options });
    engines.push(stt);
    return stt;
  }
  const seen = (name: string, count = 1) =>
    vi.waitFor(() => expect(events(name).length).toBeGreaterThanOrEqual(count), { timeout: 10_000, interval: 10 });
  const isAlive = (pid: number | undefined): boolean => {
    try {
      process.kill(pid as number, 0);
      return true;
    } catch {
      return false;
    }
  };

  it("arranca una sola vez para varias frases, solo en la interfaz local, y manda un WAV con el idioma", async () => {
    const stt = build();
    for (let i = 0; i < 3; i += 1) {
      await expect(stt.transcribeBuffer(PCM)).resolves.toMatchObject({ text: "hola mundo", isFinal: true });
    }
    expect(events("start")).toHaveLength(1);
    expect(events("start")[0]?.host).toBe("127.0.0.1");
    expect(events("inference")).toHaveLength(3);
    expect(events("inference")[0]).toMatchObject({ language: "es", wavBytes: 44 + PCM.length });
    expect(events("cli")).toHaveLength(0);
  });

  it("espera a que cargue el modelo sin gastar el tiempo límite de la primera frase", async () => {
    await behave({ loadMs: 1500 });
    config.timeoutMs = 1000;
    await expect(build().transcribeBuffer(PCM)).resolves.toMatchObject({ text: "hola mundo" });
    expect(events("cli")).toHaveLength(0);
  });

  it("dos frases a la vez comparten el arranque y se atienden de a una", async () => {
    await behave({ inferMs: 50 });
    const stt = build();
    const results = await Promise.all([stt.transcribeBuffer(PCM), stt.transcribeBuffer(PCM)]);
    expect(results.map((result) => result.text)).toEqual(["hola mundo", "hola mundo"]);
    expect(events().map((item) => item.event)).toEqual(["start", "inference", "done", "inference", "done"]);
  });

  it("si se cae a mitad de una frase usa la CLI, y después vuelve a un servidor nuevo", async () => {
    await behave({ crashOnInference: true });
    const stt = build();
    await expect(stt.transcribeBuffer(PCM)).resolves.toMatchObject({ text: "desde la cli" });
    await behave({});
    await seen("start", 2);
    await stt.initialize();
    await expect(stt.transcribeBuffer(PCM)).resolves.toMatchObject({ text: "hola mundo" });
    const [first, second] = events("start");
    expect(second?.pid).not.toBe(first?.pid);
    expect(lines.join("\n")).toContain("se transcribe con whisper-cli");
  });

  it("si se cae sin nadie hablando, vuelve a arrancar solo", async () => {
    const stt = build();
    await stt.initialize();
    process.kill(events("start")[0]?.pid as number, "SIGKILL");
    await seen("start", 2);
    await stt.initialize();
    await expect(stt.transcribeBuffer(PCM)).resolves.toMatchObject({ text: "hola mundo" });
  });

  it("espera cada vez más entre reinicios seguidos", async () => {
    await behave({ exitOnStart: true });
    const stt = build();
    await expect(stt.initialize()).rejects.toThrow(/código 3.*failed to initialize/s);
    await seen("start", 4);
    await stt.cleanup();
    const waits = lines
      .map((line) => (JSON.parse(line) as { retryInMs?: number }).retryInMs)
      .filter((wait) => wait !== undefined);
    expect(waits.slice(0, 3)).toEqual([10, 20, 40]);
  });

  it("entre reinicios usa la CLI enseguida", async () => {
    await behave({ exitOnStart: true });
    const stt = build({ restartBaseMs: 30_000 });
    await expect(stt.transcribeBuffer(PCM)).resolves.toMatchObject({ text: "desde la cli" });
    await expect(stt.transcribeBuffer(PCM)).resolves.toMatchObject({ text: "desde la cli" });
    expect(events("start")).toHaveLength(1);
  });

  it("sin whisper-server usa la CLI, avisa y no insiste", async () => {
    config.serverBinaryPath = path.join(dir, "no-existe");
    const stt = build();
    await expect(stt.transcribeBuffer(PCM)).resolves.toMatchObject({ text: "desde la cli" });
    await expect(stt.transcribeBuffer(PCM)).resolves.toMatchObject({ text: "desde la cli" });
    expect(lines.filter((line) => line.includes("no se puede ejecutar"))).toHaveLength(1);
  });

  it("si no carga a tiempo lo mata y usa la CLI", async () => {
    await behave({ loadMs: 60_000 });
    const stt = build({ startTimeoutMs: 1000, restartBaseMs: 30_000 });
    await expect(stt.transcribeBuffer(PCM)).resolves.toMatchObject({ text: "desde la cli" });
    expect(isAlive(events("start")[0]?.pid)).toBe(false);
    expect(lines.join("\n")).toContain("no estuvo listo en 1000 ms");
  });

  it.each([
    ["un error HTTP", { status: 500 }],
    ["una respuesta que no es JSON", { body: "Invalid request" }],
    ["una respuesta sin texto", { body: '{"error":"x"}' }],
  ])("usa la CLI ante %s", async (_name, behavior) => {
    await behave(behavior);
    await expect(build().transcribeBuffer(PCM)).resolves.toMatchObject({ text: "desde la cli" });
  });

  it("si también falla la CLI, dice los dos motivos y no inventa texto", async () => {
    config.serverBinaryPath = path.join(dir, "no-existe");
    config.binaryPath = path.join(dir, "tampoco");
    await expect(build().transcribeBuffer(PCM)).rejects.toThrow(/whisper-server: .*whisper-cli: No se encontró/);
  });

  it("sin modelo falla con la ruta que buscó", async () => {
    config.modelPath = path.join(dir, "ggml-small.bin");
    await expect(build().transcribeBuffer(PCM)).rejects.toThrow(/No se encontró el modelo.*ggml-small\.bin/);
  });

  it("al vencer el tiempo límite falla una sola vez, sin CLI, y cambia el servidor colgado", async () => {
    await behave({ hang: true });
    config.timeoutMs = 300;
    const stt = build();
    await expect(stt.transcribeBuffer(PCM)).rejects.toThrow(/tiempo límite \(300 ms\)/);
    expect(events("cli")).toHaveLength(0);
    await behave({});
    await seen("start", 2);
    await stt.initialize();
    expect(isAlive(events("start")[0]?.pid)).toBe(false);
  });

  it("el tiempo límite cubre también al respaldo", async () => {
    config.serverBinaryPath = path.join(dir, "no-existe");
    config.binaryPath = await script("cli-lenta", "exec sleep 30");
    config.timeoutMs = 300;
    await expect(build().transcribeBuffer(PCM)).rejects.toThrow(/tiempo límite \(300 ms\)/);
  });

  it("cancelar corta la inferencia, no usa la CLI y deja el servidor listo para la próxima", async () => {
    await behave({ hang: true });
    const stt = build();
    const controller = new AbortController();
    const pending = stt.transcribeBuffer(PCM, 16000, controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError", message: "Transcripción cancelada" });
    await seen("inference");
    controller.abort();
    await rejected;
    await seen("aborted");
    await behave({});
    await expect(stt.transcribeBuffer(PCM)).resolves.toMatchObject({ text: "hola mundo" });
    expect(events("start")).toHaveLength(1);
    expect(events("cli")).toHaveLength(0);
  });

  it("cancelar una frase en cola no llega al servidor ni frena a la siguiente", async () => {
    await behave({ hang: true });
    const stt = build();
    const [first, second] = [new AbortController(), new AbortController()];
    const inFlight = expect(stt.transcribeBuffer(PCM, 16000, first.signal)).rejects.toThrow(/cancelada/);
    await seen("inference");
    const queued = expect(stt.transcribeBuffer(PCM, 16000, second.signal)).rejects.toThrow(/cancelada/);
    const third = stt.transcribeBuffer(PCM);
    second.abort();
    await queued;
    await behave({});
    first.abort();
    await inFlight;
    await expect(third).resolves.toMatchObject({ text: "hola mundo" });
    expect(events("inference")).toHaveLength(2);
  });

  it("cancelar mientras carga el modelo responde enseguida y el servidor sigue cargando", async () => {
    await behave({ loadMs: 500 });
    const stt = build();
    const controller = new AbortController();
    const pending = stt.transcribeBuffer(PCM, 16000, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await expect(stt.transcribeBuffer(PCM)).resolves.toMatchObject({ text: "hola mundo" });
    expect(events("start")).toHaveLength(1);
    expect(events("cli")).toHaveLength(0);
  });

  it("cleanup mata el proceso, cancela lo que estaba en curso y no lo vuelve a arrancar", async () => {
    await behave({ hang: true });
    const stt = build();
    const rejected = expect(stt.transcribeBuffer(PCM)).rejects.toMatchObject({ name: "AbortError" });
    await seen("inference");
    const pid = events("start")[0]?.pid;
    expect(isAlive(pid)).toBe(true);
    await stt.cleanup();
    expect(isAlive(pid)).toBe(false);
    await rejected;
    await expect(stt.transcribeBuffer(PCM)).rejects.toThrow(/cancelada/);
    expect(events("start")).toHaveLength(1);
  });

  it("cleanup durante la carga tampoco deja el proceso", async () => {
    await behave({ loadMs: 60_000 });
    const stt = build();
    const starting = expect(stt.initialize()).rejects.toThrow(/se apagó/);
    await seen("start");
    await stt.cleanup();
    await starting;
    expect(isAlive(events("start")[0]?.pid)).toBe(false);
  });

  it("consume la salida del servidor aunque sea mucha y no registra lo que se dijo", async () => {
    await behave({ noise: 1_000_000 });
    const stt = build();
    await stt.transcribeBuffer(PCM);
    await expect(stt.transcribeBuffer(PCM)).resolves.toMatchObject({ text: "hola mundo" });
    expect(lines.join("\n")).not.toMatch(/hola|xxx/);
  });

  it("createSpeechToText elige el motor y con el servidor carga el modelo por adelantado", async () => {
    const logger = createLogger({ service: "test", write: () => undefined });
    expect(createSpeechToText({ config: { ...config, runner: "cli" }, logger })).toBeInstanceOf(WhisperCppSTT);
    const stt = createSpeechToText({ config, logger });
    engines.push(stt as WhisperServerSTT);
    await seen("start");
  });
});

describe("parseWhisperServerJson", () => {
  it("une los segmentos y acepta el silencio", () => {
    expect(parseWhisperServerJson('{"text":" Hola,\\n ¿qué tal?\\n"}')).toBe("Hola, ¿qué tal?");
    expect(parseWhisperServerJson('{"text":""}')).toBe("");
  });

  it("rechaza lo que no trae texto", () => {
    expect(() => parseWhisperServerJson("null")).toThrow(/falta "text"/);
    expect(() => parseWhisperServerJson("<html>")).toThrow(/no es JSON/);
  });
});
