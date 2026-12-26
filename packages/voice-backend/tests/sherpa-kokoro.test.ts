import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createLogger } from "@social-pilot/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadVoiceConfig } from "../src/config.js";
import {
  findKokoroFiles,
  float32ToPcm16,
  kokoroSpeakerId,
  loadSherpaKokoro,
  SherpaKokoroTTS,
  type KokoroLoader,
  type OfflineTtsLike,
} from "../src/tts/sherpa-kokoro.js";
import type { TTSAudioChunk, VoiceBackendConfig } from "../src/types.js";

const logger = createLogger({ service: "test", level: "error", write: () => undefined });
const MODEL_FILES = ["model.onnx", "model.int8.onnx", "voices.bin", "tokens.txt", "lexicon-us-en.txt"];

type Request = Parameters<OfflineTtsLike["generateAsync"]>[0];

/**
 * Sintetizador falso: no carga ningún modelo. Por cada oración entrega 0,1 s de un tono fijo
 * a 24 kHz, como hace Kokoro con `onProgress`, y guarda lo que se le pidió.
 */
function fakeSynthesizer(options: { numSpeakers?: number; delayMs?: number } = {}) {
  const requests: Request[] = [];
  const tts: OfflineTtsLike = {
    numSpeakers: options.numSpeakers ?? 54,
    sampleRate: 24000,
    async generateAsync(request) {
      requests.push(request);
      const all: number[] = [];
      for (const _sentence of request.generationConfig.phonemeCodepoints) {
        if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        const samples = new Float32Array(2400).fill(0.5);
        all.push(...samples);
        if (request.onProgress?.({ samples, progress: 0 }) === 0) break;
      }
      return { samples: Float32Array.from(all), sampleRate: 24000 };
    },
  };
  return { tts, requests };
}

function config(overrides: Partial<VoiceBackendConfig["tts"]> = {}): VoiceBackendConfig["tts"] {
  return { engine: "kokoro", voice: "es_AR-daniela-high", modelDir: "/modelo/falso", ...overrides };
}

describe("findKokoroFiles", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "kokoro-test-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("encuentra los archivos y prefiere el modelo fp32, que es el más rápido en CPU", async () => {
    for (const name of MODEL_FILES) await writeFile(path.join(dir, name), "simulado");
    expect(await findKokoroFiles(dir)).toEqual({
      model: path.join(dir, "model.onnx"),
      voices: path.join(dir, "voices.bin"),
      tokens: path.join(dir, "tokens.txt"),
      lexicon: path.join(dir, "lexicon-us-en.txt"),
    });
  });

  it("con solo el int8 usa ese", async () => {
    for (const name of MODEL_FILES.filter((file) => file !== "model.onnx")) await writeFile(path.join(dir, name), "simulado");
    expect((await findKokoroFiles(dir)).model).toBe(path.join(dir, "model.int8.onnx"));
  });

  it("una carpeta incompleta falla nombrando lo que falta", async () => {
    await writeFile(path.join(dir, "model.onnx"), "simulado");
    await expect(findKokoroFiles(dir)).rejects.toThrow(/le falta: voices\.bin, tokens\.txt, lexicon\*\.txt/);
    await expect(findKokoroFiles(path.join(dir, "no-existe"))).rejects.toThrow(/No se encontró la carpeta del modelo Kokoro/);
  });
});

describe("SherpaKokoroTTS", () => {
  it("entrega PCM16 por oración con la voz y la velocidad elegidas", async () => {
    const fake = fakeSynthesizer();
    const loader = vi.fn<KokoroLoader>(async () => fake.tts);
    const dir = await mkdtemp(path.join(os.tmpdir(), "kokoro-test-"));
    try {
      for (const name of MODEL_FILES) await writeFile(path.join(dir, name), "simulado");
      const tts = new SherpaKokoroTTS({ config: config({ modelDir: dir, kokoroVoice: "em_alex", rate: 1.1, numThreads: 3 }), logger, loadTts: loader });
      const chunks: TTSAudioChunk[] = [];
      const result = await tts.speak("Hola, ¿cómo estás? Mañana hay reunión.", { onChunk: (chunk) => chunks.push(chunk) });

      expect(loader).toHaveBeenCalledWith(expect.objectContaining({ model: path.join(dir, "model.onnx") }), 3);
      expect(chunks).toHaveLength(2);
      expect(chunks.every((chunk) => chunk.sampleRate === 24000 && chunk.pcm.length === 4800)).toBe(true);
      expect(chunks[0]?.pcm.readInt16LE(0)).toBe(Math.round(0.5 * 32767));
      expect(result).toEqual({ sampleRate: 24000, bytes: 9600, duration: 0.2 });

      const request = fake.requests[0] as Request;
      expect(request).toMatchObject({ sid: 29, speed: 1.1, generationConfig: { sid: 29, speed: 1.1 } });
      const sentences = request.generationConfig.phonemeCodepoints.map((cps) => String.fromCodePoint(...cps));
      expect(sentences).toEqual(["ˈola, kˈomo estˈas?", "maɲˈana ˈaj rewnjˈon."]);

      // La velocidad del turno gana sobre la configurada; el modelo se carga una sola vez.
      await tts.speak("Listo.", { rate: 0.8 });
      expect(fake.requests[1]).toMatchObject({ speed: 0.8 });
      expect(loader).toHaveBeenCalledTimes(1);
      expect(tts.isActive()).toBe(false);
      await tts.cleanup();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("cambia tʃ por el símbolo ʧ de Kokoro", async () => {
    const fake = fakeSynthesizer();
    const tts = new SherpaKokoroTTS({ config: config(), logger, loadTts: async () => fake.tts });
    // Sin carpeta real: la búsqueda de archivos se saltea porque el modelo ya está cargado.
    (tts as unknown as { tts: Promise<OfflineTtsLike> }).tts = Promise.resolve(fake.tts);
    await tts.speak("Mucho gusto.");
    const text = String.fromCodePoint(...(fake.requests[0]?.generationConfig.phonemeCodepoints[0] ?? []));
    expect(text).toContain("ʧ");
    expect(text).not.toContain("tʃ");
  });

  it("texto vacío falla sin cargar el modelo", async () => {
    const loader = vi.fn<KokoroLoader>();
    const tts = new SherpaKokoroTTS({ config: config(), logger, loadTts: loader });
    await expect(tts.speak("   ")).rejects.toThrow(/No hay texto para sintetizar/);
    await expect(tts.speak("¿¡ !?")).rejects.toThrow(/No hay texto/);
    expect(loader).not.toHaveBeenCalled();
  });

  it("una voz desconocida o sin carpeta falla con el error a la vista y se puede reintentar", async () => {
    const loader = vi.fn<KokoroLoader>(async () => fakeSynthesizer().tts);
    const unknown = new SherpaKokoroTTS({ config: config({ kokoroVoice: "af_heart" }), logger, loadTts: loader });
    await expect(unknown.speak("Hola.")).rejects.toThrow(/Voz de Kokoro desconocida: "af_heart".*ef_dora, em_alex, em_santa/);
    const noDir = new SherpaKokoroTTS({ config: { engine: "kokoro", voice: "es_AR-daniela-high" }, logger, loadTts: loader });
    await expect(noDir.initialize()).rejects.toThrow(/TTS_MODEL_DIR/);
    await expect(noDir.speak("Hola.")).rejects.toThrow(/TTS_MODEL_DIR/);
    expect(loader).not.toHaveBeenCalled();
  });

  it("un modelo con menos voces no es Kokoro v1.0", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kokoro-test-"));
    try {
      for (const name of MODEL_FILES) await writeFile(path.join(dir, name), "simulado");
      const tts = new SherpaKokoroTTS({ config: config({ modelDir: dir }), logger, loadTts: async () => fakeSynthesizer({ numSpeakers: 11 }).tts });
      await expect(tts.speak("Hola.")).rejects.toThrow(/tiene 11 voces/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("una señal cancelada corta en la oración siguiente y no deja audio viejo", async () => {
    const fake = fakeSynthesizer({ delayMs: 5 });
    const tts = new SherpaKokoroTTS({ config: config(), logger });
    (tts as unknown as { tts: Promise<OfflineTtsLike> }).tts = Promise.resolve(fake.tts);
    const controller = new AbortController();
    const chunks: TTSAudioChunk[] = [];
    const speaking = tts.speak("Uno. Dos. Tres. Cuatro.", {
      signal: controller.signal,
      onChunk: (chunk) => {
        chunks.push(chunk);
        controller.abort();
      },
    });
    await expect(speaking).rejects.toMatchObject({ name: "AbortError" });
    expect(chunks).toHaveLength(1);

    const already = new AbortController();
    already.abort();
    await expect(tts.speak("Hola.", { signal: already.signal })).rejects.toMatchObject({ name: "AbortError" });
    // La cola sigue después de una cancelación.
    await expect(tts.speak("Hola.")).resolves.toMatchObject({ bytes: 4800 });
  });

  it("float32ToPcm16 recorta lo que se pasa de [-1, 1]", () => {
    const pcm = float32ToPcm16(Float32Array.from([0, 1, -1, 2, -3]));
    expect([0, 1, 2, 3, 4].map((i) => pcm.readInt16LE(i * 2))).toEqual([0, 32767, -32768, 32767, -32768]);
  });

  it("kokoroSpeakerId conoce las tres voces en español", () => {
    expect(["ef_dora", "em_alex", "em_santa"].map(kokoroSpeakerId)).toEqual([28, 29, 53]);
    expect(() => kokoroSpeakerId("ef_nadie")).toThrow(/desconocida/);
  });
});

describe("loadSherpaKokoro", () => {
  it("con archivos que no son un modelo falla en vez de simular voz", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kokoro-test-"));
    try {
      for (const name of MODEL_FILES) await writeFile(path.join(dir, name), "simulado");
      const files = await findKokoroFiles(dir);
      // Sin el paquete opcional falla al importarlo; con él, al leer los archivos.
      await expect(loadSherpaKokoro(files, 1)).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("configuración de la voz", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("Piper sigue por defecto y otros motores no cambian la configuración", () => {
    vi.stubEnv("TTS_ENGINE", "");
    expect(loadVoiceConfig().tts.engine).toBe("piper");
    vi.stubEnv("TTS_ENGINE", "speech-server");
    expect(loadVoiceConfig().tts.engine).toBe("piper");
  });

  it("TTS_ENGINE=kokoro toma carpeta, voz, velocidad e hilos", () => {
    vi.stubEnv("TTS_ENGINE", " Kokoro ");
    vi.stubEnv("TTS_MODEL_DIR", " /modelos/kokoro ");
    vi.stubEnv("TTS_VOICE", "em_santa");
    vi.stubEnv("TTS_SPEED", "1.2");
    vi.stubEnv("TTS_THREADS", "2");
    expect(loadVoiceConfig().tts).toMatchObject({ engine: "kokoro", modelDir: "/modelos/kokoro", kokoroVoice: "em_santa", rate: 1.2, numThreads: 2 });
  });

  it("kokoro sin carpeta, con una voz que no es en español o con valores fuera de rango no arranca", () => {
    vi.stubEnv("TTS_ENGINE", "kokoro");
    vi.stubEnv("TTS_MODEL_DIR", "");
    expect(() => loadVoiceConfig()).toThrow(/TTS_MODEL_DIR/);
    vi.stubEnv("TTS_MODEL_DIR", "/modelos/kokoro");
    vi.stubEnv("TTS_VOICE", "af_heart");
    expect(() => loadVoiceConfig()).toThrow(/TTS_VOICE: voz de Kokoro desconocida/);
    vi.stubEnv("TTS_VOICE", "");
    vi.stubEnv("TTS_SPEED", "5");
    expect(() => loadVoiceConfig()).toThrow(/TTS_SPEED/);
    vi.stubEnv("TTS_SPEED", "");
    vi.stubEnv("TTS_THREADS", "cero");
    expect(() => loadVoiceConfig()).toThrow(/TTS_THREADS/);
  });
});
