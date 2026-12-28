import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createLogger } from "@social-pilot/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadVoiceConfig } from "../src/config.js";
import { createSpeechToText } from "../src/stt/index.js";
import {
  findParakeetFiles,
  loadSherpaRecognizer,
  pcm16ToFloat32,
  SherpaParakeetSTT,
  type OfflineRecognizerLike,
  type RecognizerLoader,
} from "../src/stt/sherpa-parakeet.js";
import type { VoiceBackendConfig } from "../src/types.js";

const logger = createLogger({ service: "test", level: "error" });

/** Reconocedor simulado: no carga ningún modelo; devuelve un texto fijo y cuenta muestras. */
function fakeRecognizer(options: { text?: string; delayMs?: number } = {}) {
  const seen: Array<{ samples: number; sampleRate: number; first: number }> = [];
  const recognizer: OfflineRecognizerLike = {
    createStream() {
      const stream = {
        acceptWaveform(wave: { samples: Float32Array; sampleRate: number }) {
          seen.push({ samples: wave.samples.length, sampleRate: wave.sampleRate, first: wave.samples[0] ?? 0 });
        },
      };
      return stream;
    },
    async decodeAsync() {
      if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      return { text: options.text ?? " hola mundo " };
    },
  };
  return { recognizer, seen };
}

describe("findParakeetFiles", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "parakeet-test-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("prefiere los archivos int8 y encuentra tokens.txt", async () => {
    for (const name of ["encoder.onnx", "encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"]) {
      await writeFile(path.join(dir, name), "simulado");
    }
    const files = await findParakeetFiles(dir);
    expect(files).toEqual({
      encoder: path.join(dir, "encoder.int8.onnx"),
      decoder: path.join(dir, "decoder.int8.onnx"),
      joiner: path.join(dir, "joiner.int8.onnx"),
      tokens: path.join(dir, "tokens.txt"),
    });
  });

  it("dice qué falta cuando la carpeta no tiene los archivos", async () => {
    await writeFile(path.join(dir, "encoder.int8.onnx"), "simulado");
    await expect(findParakeetFiles(dir)).rejects.toThrow(/decoder\*\.onnx, joiner\*\.onnx, tokens\.txt/);
  });

  it("falla con la ruta si la carpeta no existe", async () => {
    await expect(findParakeetFiles(path.join(dir, "no-existe"))).rejects.toThrow(/STT_MODEL_DIR/);
  });
});

describe("pcm16ToFloat32", () => {
  it("convierte PCM 16-bit a float en [-1, 1)", () => {
    const pcm = Buffer.alloc(6);
    pcm.writeInt16LE(-32768, 0);
    pcm.writeInt16LE(0, 2);
    pcm.writeInt16LE(16384, 4);
    expect(Array.from(pcm16ToFloat32(pcm))).toEqual([-1, 0, 0.5]);
  });
});

describe("SherpaParakeetSTT con reconocedor simulado", () => {
  let dir: string;
  let config: VoiceBackendConfig["stt"];
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "parakeet-test-"));
    for (const name of ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"]) {
      await writeFile(path.join(dir, name), "simulado");
    }
    config = { engine: "parakeet", model: "base", language: "es-AR", parakeetDir: dir, numThreads: 3 };
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  });

  it("transcribe con el modelo cargado una sola vez", async () => {
    const { recognizer, seen } = fakeRecognizer();
    const loader = vi.fn<RecognizerLoader>(async () => recognizer);
    const stt = new SherpaParakeetSTT({ config, logger, loadRecognizer: loader });
    const pcm = Buffer.alloc(3200);
    pcm.writeInt16LE(16384, 0);

    const first = await stt.transcribeBuffer(pcm);
    await stt.transcribeBuffer(pcm, 8000);

    expect(first).toEqual({ text: "hola mundo", confidence: 0.9, language: "es-AR", isFinal: true });
    expect(loader).toHaveBeenCalledTimes(1);
    expect(loader).toHaveBeenCalledWith(dir, 3);
    expect(seen).toEqual([
      { samples: 1600, sampleRate: 16000, first: 0.5 },
      { samples: 1600, sampleRate: 8000, first: 0.5 },
    ]);
    await stt.cleanup();
  });

  it("rechaza el audio vacío sin cargar el modelo", async () => {
    const loader = vi.fn<RecognizerLoader>();
    const stt = new SherpaParakeetSTT({ config, logger, loadRecognizer: loader });
    await expect(stt.transcribeBuffer(Buffer.alloc(0))).rejects.toThrow(/No hay audio/);
    await expect(stt.transcribeBuffer(Buffer.alloc(1))).rejects.toThrow(/No hay audio/);
    expect(loader).not.toHaveBeenCalled();
  });

  it("sin carpeta del modelo falla a la vista y no inventa texto", async () => {
    vi.stubEnv("STT_MODEL_DIR", "");
    const { parakeetDir: _dir, ...withoutDir } = config;
    const stt = new SherpaParakeetSTT({ config: withoutDir, logger, loadRecognizer: vi.fn() });
    await expect(stt.transcribeBuffer(Buffer.alloc(320))).rejects.toThrow(/STT_MODEL_DIR/);
    vi.unstubAllEnvs();
  });

  it("si la carga falla, la próxima frase lo vuelve a intentar", async () => {
    const { recognizer } = fakeRecognizer({ text: "segunda" });
    const loader = vi
      .fn<RecognizerLoader>()
      .mockRejectedValueOnce(new Error("modelo simulado roto"))
      .mockResolvedValueOnce(recognizer);
    const stt = new SherpaParakeetSTT({ config, logger, loadRecognizer: loader });
    await expect(stt.initialize()).rejects.toThrow(/simulado roto/);
    await expect(stt.transcribeBuffer(Buffer.alloc(320))).resolves.toMatchObject({ text: "segunda" });
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("devuelve texto vacío si el reconocedor no trae texto", async () => {
    const recognizer: OfflineRecognizerLike = {
      createStream: () => ({ acceptWaveform: () => undefined }),
      decodeAsync: async () => ({}),
    };
    const stt = new SherpaParakeetSTT({ config, logger, loadRecognizer: async () => recognizer });
    await expect(stt.transcribeBuffer(Buffer.alloc(320))).resolves.toMatchObject({ text: "" });
  });

  it("una frase cancelada mientras espera en la cola no llega al reconocedor", async () => {
    const { recognizer, seen } = fakeRecognizer({ delayMs: 50 });
    const stt = new SherpaParakeetSTT({ config, logger, loadRecognizer: async () => recognizer });
    const first = stt.transcribeBuffer(Buffer.alloc(320));
    const cancel = new AbortController();
    const second = stt.transcribeBuffer(Buffer.alloc(640), 16000, cancel.signal);
    cancel.abort();
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    await expect(first).resolves.toMatchObject({ text: "hola mundo" });
    await stt.transcribeBuffer(Buffer.alloc(960));
    expect(seen.map((item) => item.samples)).toEqual([160, 480]);
  });

  it("rechaza enseguida con una señal ya cancelada", async () => {
    const stt = new SherpaParakeetSTT({ config, logger, loadRecognizer: vi.fn() });
    const cancel = new AbortController();
    cancel.abort();
    await expect(stt.transcribeBuffer(Buffer.alloc(320), 16000, cancel.signal)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("respeta el tiempo límite", async () => {
    const { recognizer } = fakeRecognizer({ delayMs: 200 });
    const stt = new SherpaParakeetSTT({ config: { ...config, timeoutMs: 20 }, logger, loadRecognizer: async () => recognizer });
    await expect(stt.transcribeBuffer(Buffer.alloc(320))).rejects.toThrow(/tiempo límite \(20 ms\)/);
  });
});

describe("loadSherpaRecognizer", () => {
  it("revisa la carpeta antes de cargar el paquete", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "parakeet-test-"));
    try {
      await expect(loadSherpaRecognizer(dir, 1)).rejects.toThrow(/le falta: encoder/);
      // Con archivos que no son un modelo: sin el paquete opcional falla al importarlo; con él, al leerlos.
      for (const name of ["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"]) await writeFile(path.join(dir, name), "simulado");
      await expect(loadSherpaRecognizer(dir, 1)).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("configuración del motor", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("Whisper sigue por defecto", () => {
    vi.stubEnv("STT_ENGINE", "");
    vi.stubEnv("STT_MODEL_DIR", "");
    expect(loadVoiceConfig().stt.engine).toBe("whisper-cpp");
  });

  it("STT_ENGINE=parakeet toma la carpeta y los hilos", () => {
    vi.stubEnv("STT_ENGINE", "parakeet");
    vi.stubEnv("STT_MODEL_DIR", " /modelos/parakeet ");
    vi.stubEnv("STT_THREADS", "4");
    expect(loadVoiceConfig().stt).toMatchObject({ engine: "parakeet", parakeetDir: "/modelos/parakeet", numThreads: 4 });
  });

  it("parakeet sin STT_MODEL_DIR no arranca", () => {
    vi.stubEnv("STT_ENGINE", "parakeet");
    vi.stubEnv("STT_MODEL_DIR", "");
    expect(() => loadVoiceConfig()).toThrow(/STT_MODEL_DIR/);
  });

  it("un motor o una cantidad de hilos inválidos fallan en vez de elegir otro", () => {
    vi.stubEnv("STT_ENGINE", "vosk");
    expect(() => loadVoiceConfig()).toThrow(/STT_ENGINE acepta: whisper-cpp, parakeet/);
    vi.stubEnv("STT_ENGINE", "");
    vi.stubEnv("STT_THREADS", "cero");
    expect(() => loadVoiceConfig()).toThrow(/STT_THREADS/);
  });

  it("createSpeechToText arma Parakeet y empieza a cargarlo", async () => {
    vi.stubEnv("STT_MODEL_DIR", "");
    const stt = createSpeechToText({ config: { engine: "parakeet", model: "base", language: "es-AR" }, logger });
    expect(stt).toBeInstanceOf(SherpaParakeetSTT);
    // Sin carpeta: el error queda a la vista en la primera frase, no se simula una transcripción.
    await expect(stt.transcribeBuffer(Buffer.alloc(320))).rejects.toThrow(/STT_MODEL_DIR/);
    await stt.cleanup();
  });
});
