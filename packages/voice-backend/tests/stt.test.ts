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
