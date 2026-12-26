/**
 * Mide la transcripción con las mismas frases por modelo y motor: latencia p50 y p95,
 * memoria máxima del proceso de whisper (Linux) y error por palabra.
 *
 *   WHISPER_SERVER_BIN=... WHISPER_CPP_BIN=... WHISPER_MODELS_DIR=... \
 *     corepack pnpm exec tsx --tsconfig tsconfig.typecheck.json scripts/bench-stt.ts <carpeta> \
 *     [--models base,small] [--engines server,cli] [--out resultado.json]
 *
 * La carpeta tiene `frase.wav` (PCM16 mono de 16 kHz) y `frase.txt` con lo que se dice.
 * No descarga nada. La primera transcripción de cada combinación es de calentamiento.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { createLogger } from "@social-pilot/core";

import { WhisperCppSTT } from "../packages/voice-backend/src/stt/whisper-cpp.js";
import { WhisperServerSTT } from "../packages/voice-backend/src/stt/whisper-server.js";
import { WHISPER_MODELS, WHISPER_RUNNERS, type VoiceBackendConfig } from "../packages/voice-backend/src/types.js";
import { percentile, wordErrors } from "./wer.js";

type Phrase = { name: string; pcm: Buffer; text: string };

function readWav(file: string): Buffer {
  const wav = readFileSync(file);
  if (wav.toString("latin1", 0, 4) !== "RIFF") throw new Error(`${file} no es un WAV.`);
  for (let at = 12; at + 8 <= wav.length; ) {
    const id = wav.toString("latin1", at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    if (id === "fmt ") {
      const [format, channels, rate, bits] = [wav.readUInt16LE(at + 8), wav.readUInt16LE(at + 10), wav.readUInt32LE(at + 12), wav.readUInt16LE(at + 22)];
      if (format !== 1 || channels !== 1 || rate !== 16000 || bits !== 16) throw new Error(`${file} no es PCM16 mono de 16 kHz.`);
    }
    if (id === "data") return wav.subarray(at + 8, Math.min(wav.length, at + 8 + size));
    at += 8 + size + (size % 2);
  }
  throw new Error(`${file} no trae audio.`);
}

/** Memoria máxima, en MB, de los procesos de whisper que lanzó este. */
function watchMemory(): () => number {
  let peak = 0;
  const sample = (): void => {
    for (const pid of readdirSync("/proc")) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        const status = readFileSync(`/proc/${pid}/status`, "utf8");
        if (!status.includes(`PPid:\t${process.pid}\n`) || !/^Name:\twhisper/.test(status)) continue;
        peak = Math.max(peak, Number(/VmHWM:\s+(\d+)/.exec(status)?.[1] ?? 0) / 1024);
      } catch {
        // Terminó mientras se leía.
      }
    }
  };
  const timer = process.platform === "linux" ? setInterval(sample, 20) : undefined;
  return () => {
    clearInterval(timer);
    return timer ? Math.round(peak) : Number.NaN;
  };
}

function choices<T extends string>(raw: string, valid: readonly T[]): T[] {
  return raw.split(",").map((item) => {
    const choice = valid.find((v) => v === item.trim());
    if (!choice) throw new Error(`Valor inválido: ${item}. Posibles: ${valid.join(", ")}.`);
    return choice;
  });
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      models: { type: "string", default: "base,small" },
      engines: { type: "string", default: "server,cli" },
      out: { type: "string" },
    },
  });
  const dir = positionals[0];
  if (!dir) throw new Error("Falta la carpeta con las frases.");
  const phrases: Phrase[] = readdirSync(dir)
    .filter((file) => file.endsWith(".wav"))
    .sort()
    .map((file) => ({
      name: file,
      pcm: readWav(path.join(dir, file)),
      text: readFileSync(path.join(dir, file.replace(/\.wav$/, ".txt")), "utf8").trim(),
    }));
  if (phrases.length === 0) throw new Error(`No hay archivos .wav en ${dir}.`);
  const audioSeconds = phrases.reduce((sum, phrase) => sum + phrase.pcm.length / 32000, 0);

  const logger = createLogger({ service: "bench-stt", level: "warn" });
  const results = [];
  for (const model of choices(values.models, WHISPER_MODELS)) {
    for (const runner of choices(values.engines, WHISPER_RUNNERS)) {
      const config: VoiceBackendConfig["stt"] = { engine: "whisper-cpp", runner, model, language: "es-AR" };
      // Sin respaldo: si el servidor falla, la medición tiene que fallar y no medir otra cosa.
      const stt = runner === "server" ? new WhisperServerSTT({ config, logger, fallback: null }) : new WhisperCppSTT({ config });
      const stopWatching = watchMemory();
      try {
        const startedAt = performance.now();
        await stt.initialize();
        const loadMs = Math.round(performance.now() - startedAt);
        await stt.transcribeBuffer((phrases[0] as Phrase).pcm);
        const detail = [];
        for (const phrase of phrases) {
          const t0 = performance.now();
          const { text } = await stt.transcribeBuffer(phrase.pcm);
          detail.push({ name: phrase.name, ms: Math.round(performance.now() - t0), expected: phrase.text, heard: text, ...wordErrors(phrase.text, text) });
        }
        const latencies = detail.map((item) => item.ms);
        results.push({
          model,
          runner,
          // La CLI no tiene carga aparte: está dentro de cada latencia.
          loadMs: runner === "server" ? loadMs : null,
          p50Ms: percentile(latencies, 50),
          p95Ms: percentile(latencies, 95),
          peakMemoryMb: stopWatching(),
          wer: detail.reduce((sum, item) => sum + item.errors, 0) / detail.reduce((sum, item) => sum + item.words, 0),
          detail,
        });
      } finally {
        stopWatching();
        await stt.cleanup();
      }
    }
  }

  console.table(results.map(({ detail: _detail, wer, ...rest }) => ({ ...rest, wer: `${(wer * 100).toFixed(1)} %` })));
  console.log(`${phrases.length} frases, ${audioSeconds.toFixed(0)} s de audio.`);
  if (values.out) writeFileSync(values.out, `${JSON.stringify({ phrases: phrases.length, audioSeconds, results }, null, 2)}\n`);
}

await main();
