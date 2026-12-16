import { describe, expect, it } from "vitest";

import { parseWhisperJson, pcmToWav, WhisperCppSTT } from "../src/stt/whisper-cpp.js";

describe("pcmToWav", () => {
  it("writes a PCM 16-bit mono WAV header", () => {
    const pcm = Buffer.from([0x01, 0x00, 0x02, 0x00]);
    const wav = pcmToWav(pcm, 16000);

    expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE");
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.readUInt32LE(40)).toBe(pcm.length);
    expect(wav.length).toBe(44 + pcm.length);
  });
});

describe("parseWhisperJson", () => {
  it("joins the transcription segments", () => {
    expect(parseWhisperJson({ transcription: [{ text: " hola " }, { text: "mundo" }] })).toBe("hola mundo");
  });

  it("rejects an invalid payload", () => {
    expect(() => parseWhisperJson({})).toThrow(/transcription/);
  });
});

describe("WhisperCppSTT", () => {
  it("fails loudly when the binary or model is missing", async () => {
    const stt = new WhisperCppSTT({
      config: {
        engine: "whisper-cpp",
        model: "base",
        language: "es-AR",
        binaryPath: "/nonexistent/whisper-cli",
        modelPath: "/nonexistent/model.bin",
      },
    });

    await expect(stt.transcribeBuffer(Buffer.from([1, 2]))).rejects.toThrow(/No se encontró/);
  });

  it("does not simulate a transcription", async () => {
    const stt = new WhisperCppSTT({
      config: { engine: "whisper-cpp", model: "base", language: "es-AR" },
    });

    await expect(stt.start()).rejects.toThrow(/grabación local/i);
  });
});

describe("WhisperCppSTT cancelación", () => {
  it("kills whisper.cpp when the turn is cancelled", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "whisper-test-"));
    const binary = path.join(dir, "fake-whisper");
    await fs.writeFile(binary, "#!/bin/sh\nsleep 5\n", "utf8");
    await fs.chmod(binary, 0o755);
    const model = path.join(dir, "model.bin");
    await fs.writeFile(model, "");
    try {
      const stt = new WhisperCppSTT({
        config: { engine: "whisper-cpp", model: "base", language: "es-AR", binaryPath: binary, modelPath: model },
      });
      const controller = new AbortController();
      const pending = stt.transcribeBuffer(Buffer.alloc(320), 16000, controller.signal);
      setTimeout(() => controller.abort(), 50);
      const started = Date.now();
      await expect(pending).rejects.toThrow(/cancelada/);
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
