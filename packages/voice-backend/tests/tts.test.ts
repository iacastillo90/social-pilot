import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createPiperTTS, type PiperTTS } from "../src/tts/piper.js";

const VOICE = "test-voice";
const SAMPLE_RATE = 22050;

async function writeFakePiper(dir: string, body: string): Promise<string> {
  const script = path.join(dir, "fake-piper");
  await fs.writeFile(script, `#!/bin/sh\ncat >/dev/null\n${body}\n`, "utf8");
  await fs.chmod(script, 0o755);
  return script;
}

describe("PiperTTS", () => {
  let dir: string;
  let modelsDir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "piper-tts-test-"));
    modelsDir = path.join(dir, "models");
    await fs.mkdir(modelsDir, { recursive: true });
    await fs.writeFile(path.join(modelsDir, `${VOICE}.onnx`), "");
    await fs.writeFile(
      path.join(modelsDir, `${VOICE}.onnx.json`),
      JSON.stringify({ audio: { sample_rate: SAMPLE_RATE } }),
    );
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  function create(binaryPath: string): PiperTTS {
    return createPiperTTS({
      config: { engine: "piper", voice: VOICE, piperPath: binaryPath, modelsDir },
      onError: () => {},
    });
  }

  it("transmite PCM crudo y reporta el sample rate del modelo", async () => {
    const binary = await writeFakePiper(dir, "printf '\\001\\002\\003\\004'");
    const tts = create(binary);
    const chunks: Buffer[] = [];

    const result = await tts.speak("hola", {
      onChunk: (chunk) => {
        expect(chunk.sampleRate).toBe(SAMPLE_RATE);
        chunks.push(chunk.pcm);
      },
    });

    expect(Buffer.concat(chunks)).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(result).toMatchObject({ sampleRate: SAMPLE_RATE, bytes: 4 });
    expect(result.duration).toBeCloseTo(4 / (SAMPLE_RATE * 2), 6);
  });

  it("cancela la síntesis en curso cuando se aborta", async () => {
    const binary = await writeFakePiper(dir, "sleep 5\nprintf '\\001'");
    const tts = create(binary);
    const controller = new AbortController();

    const pending = tts.speak("hola", { signal: controller.signal });
    setTimeout(() => controller.abort(), 50);

    await expect(pending).rejects.toThrow(/cancelada/);
    expect(tts.isActive()).toBe(false);
  });

  it("dos sesiones hablan a la vez y cancelar una no corta la otra", async () => {
    const binary = await writeFakePiper(dir, "sleep 0.2\nprintf '\\001\\002'");
    const tts = create(binary);
    const first = new AbortController();

    const a = tts.speak("uno", { signal: first.signal });
    const b = tts.speak("dos");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tts.isActive()).toBe(true);
    first.abort();

    await expect(a).rejects.toThrow(/cancelada/);
    await expect(b).resolves.toMatchObject({ bytes: 2 });
    expect(tts.isActive()).toBe(false);
  });

  it("falla con un error claro si falta el modelo", async () => {
    const binary = await writeFakePiper(dir, "printf '\\001'");
    const tts = createPiperTTS({
      config: { engine: "piper", voice: "no-existe", piperPath: binary, modelsDir },
      onError: () => {},
    });

    await expect(tts.speak("hola")).rejects.toThrow(/Modelo de Piper no encontrado/);
  });

  it("falla con un error claro si falta el binario", async () => {
    const tts = create(path.join(dir, "no-existe-piper"));

    await expect(tts.speak("hola")).rejects.toThrow(/PIPER_BIN/);
  });
});
