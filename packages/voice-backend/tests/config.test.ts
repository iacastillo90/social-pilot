import { afterEach, describe, expect, it, vi } from "vitest";

import { loadVoiceConfig } from "../src/config.js";
import { resolveModelPath } from "../src/stt/common.js";

describe("loadVoiceConfig", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("sin variables usa whisper base y Piper con la voz en español", () => {
    for (const key of ["WHISPER_ENGINE", "WHISPER_MODEL", "WHISPER_SERVER_BIN", "WHISPER_CPP_BIN", "WHISPER_MODEL_PATH", "WHISPER_TIMEOUT_MS", "PIPER_BIN", "PIPER_MODELS_DIR", "PIPER_VOICE", "PIPER_RATE"]) {
      vi.stubEnv(key, "");
    }
    const config = loadVoiceConfig();
    expect(config.stt).toMatchObject({ engine: "whisper-cpp", runner: "server", model: "base", language: "es-AR" });
    expect(config.stt.binaryPath).toBeUndefined();
    expect(config.tts).toMatchObject({ engine: "piper", voice: "es_AR-daniela-high", rate: 1 });
    expect(config.audio).toEqual({ sampleRate: 16000, channels: 1 });
  });

  it("toma rutas, voz y tiempos del entorno", () => {
    vi.stubEnv("WHISPER_CPP_BIN", "/opt/whisper/main");
    vi.stubEnv("WHISPER_MODEL_PATH", "/models/ggml-base.bin");
    vi.stubEnv("WHISPER_TIMEOUT_MS", "45000");
    vi.stubEnv("PIPER_BIN", "/opt/piper/piper");
    vi.stubEnv("PIPER_MODELS_DIR", "/models/piper");
    vi.stubEnv("PIPER_VOICE", "es_MX-claude-high");
    vi.stubEnv("PIPER_RATE", "1.2");
    const config = loadVoiceConfig();
    expect(config.stt).toMatchObject({ binaryPath: "/opt/whisper/main", modelPath: "/models/ggml-base.bin", timeoutMs: 45000 });
    expect(config.tts).toMatchObject({ piperPath: "/opt/piper/piper", modelsDir: "/models/piper", voice: "es_MX-claude-high", rate: 1.2 });
  });

  it("ignora tiempos y velocidades que no son números positivos", () => {
    vi.stubEnv("WHISPER_TIMEOUT_MS", "-5");
    vi.stubEnv("PIPER_RATE", "rápido");
    const config = loadVoiceConfig();
    expect(config.stt.timeoutMs).toBeUndefined();
    expect(config.tts.rate).toBe(1);
  });

  it("elige motor y modelo de whisper, y falla claro si no existen", () => {
    vi.stubEnv("WHISPER_ENGINE", "cli");
    vi.stubEnv("WHISPER_MODEL", "large-v3-turbo-q5_0");
    vi.stubEnv("WHISPER_SERVER_BIN", "/opt/whisper/whisper-server");
    expect(loadVoiceConfig().stt).toMatchObject({
      runner: "cli",
      model: "large-v3-turbo-q5_0",
      serverBinaryPath: "/opt/whisper/whisper-server",
    });
    vi.stubEnv("WHISPER_MODEL", "enorme");
    expect(() => loadVoiceConfig()).toThrow(/WHISPER_MODEL inválido: "enorme".*base, small, large-v3-turbo-q5_0/);
    vi.stubEnv("WHISPER_MODEL", "small");
    vi.stubEnv("WHISPER_ENGINE", "gpu");
    expect(() => loadVoiceConfig()).toThrow(/WHISPER_ENGINE inválido: "gpu".*server, cli/);
  });

  it("busca el archivo del modelo elegido, salvo que haya una ruta explícita", () => {
    vi.stubEnv("WHISPER_MODEL", "small");
    vi.stubEnv("WHISPER_MODELS_DIR", "/models");
    vi.stubEnv("WHISPER_MODEL_PATH", "");
    expect(resolveModelPath(loadVoiceConfig().stt)).toBe("/models/ggml-small.bin");
    vi.stubEnv("WHISPER_MODEL_PATH", "/otro/modelo.bin");
    expect(resolveModelPath(loadVoiceConfig().stt)).toBe("/otro/modelo.bin");
    vi.stubEnv("WHISPER_MODEL_PATH", "");
    vi.stubEnv("WHISPER_MODELS_DIR", "");
    expect(() => resolveModelPath(loadVoiceConfig().stt)).toThrow(/Falta el modelo/);
  });

  it("lo que pasa el código gana sobre el entorno", () => {
    vi.stubEnv("PIPER_VOICE", "es_MX-claude-high");
    const config = loadVoiceConfig({ tts: { engine: "piper", voice: "es_ES-davefx-medium", rate: 0.9 }, logLevel: "warn" });
    expect(config.tts.voice).toBe("es_ES-davefx-medium");
    expect(config.tts.rate).toBe(0.9);
    expect(config.logLevel).toBe("warn");
  });
});
