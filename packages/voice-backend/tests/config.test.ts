import { afterEach, describe, expect, it, vi } from "vitest";

import { loadVoiceConfig } from "../src/config.js";

describe("loadVoiceConfig", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("sin variables usa whisper base y Piper con la voz en español", () => {
    for (const key of ["WHISPER_CPP_BIN", "WHISPER_MODEL_PATH", "WHISPER_TIMEOUT_MS", "PIPER_BIN", "PIPER_MODELS_DIR", "PIPER_VOICE", "PIPER_RATE"]) {
      vi.stubEnv(key, "");
    }
    const config = loadVoiceConfig();
    expect(config.stt).toMatchObject({ engine: "whisper-cpp", model: "base", language: "es-AR" });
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

  it("lo que pasa el código gana sobre el entorno", () => {
    vi.stubEnv("PIPER_VOICE", "es_MX-claude-high");
    const config = loadVoiceConfig({ tts: { engine: "piper", voice: "es_ES-davefx-medium", rate: 0.9 }, logLevel: "warn" });
    expect(config.tts.voice).toBe("es_ES-davefx-medium");
    expect(config.tts.rate).toBe(0.9);
    expect(config.logLevel).toBe("warn");
  });
});
