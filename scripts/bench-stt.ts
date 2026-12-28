/**
 * Mide la transcripción con las mismas frases por modelo y motor: latencia p50 y p95,
 * memoria máxima (Linux) y error por palabra.
 *
 *   WHISPER_SERVER_BIN=... WHISPER_CPP_BIN=... WHISPER_MODELS_DIR=... \
 *     corepack pnpm exec tsx --tsconfig tsconfig.typecheck.json scripts/bench-stt.ts <carpeta> \
 *     [--models base,small] [--engines server,cli] [--out resultado.json]
 *
 * Motores en sherpa-onnx-node (dependencia opcional de voice-backend), dentro de este proceso:
 *   --engines parakeet        con SHERPA_PARAKEET_DIR (o STT_MODEL_DIR): Parakeet TDT, el motor opcional.
 *   --engines sherpa-whisper  con SHERPA_WHISPER_DIR: Whisper en sherpa-onnx, solo para comparar en el
 *                             mismo motor (el proyecto usa whisper.cpp). Toma `*-encoder[.int8].onnx`.
 * Su memoria es la del proceso entero (incluye Node): mide cada uno en una ejecución aparte.
 *
 * La carpeta tiene `frase.wav` (PCM16 mono de 16 kHz) y `frase.txt` con lo que se dice.
 * No descarga nada. La primera transcripción de cada combinación es de calentamiento.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { createLogger } from "@social-pilot/core";

import {
  importSherpa,
  SherpaParakeetSTT,
  type OfflineRecognizerLike,
} from "../packages/voice-backend/src/stt/sherpa-parakeet.js";
import { WhisperCppSTT } from "../packages/voice-backend/src/stt/whisper-cpp.js";
import { WhisperServerSTT } from "../packages/voice-backend/src/stt/whisper-server.js";
import { WHISPER_MODELS, WHISPER_RUNNERS, type VoiceBackendConfig } from "../packages/voice-backend/src/types.js";
import { percentile, wordErrors } from "./wer.js";

type Phrase = { name: string; pcm: Buffer; text: string };
type Engine = Pick<SherpaParakeetSTT, "initialize" | "transcribeBuffer" | "cleanup">;

const SHERPA_ENGINES = ["parakeet", "sherpa-whisper"] as const;
const ENGINES = [...WHISPER_RUNNERS, ...SHERPA_ENGINES] as const;

/** Whisper en sherpa-onnx, para comparar con Parakeet en el mismo motor. Solo para medir. */
async function sherpaWhisperLoader(dir: string, numThreads: number): Promise<OfflineRecognizerLike> {
  const files = readdirSync(dir).sort();
  const pick = (part: string): string => {
    const found = files.filter((name) => name.includes(part) && name.endsWith(".onnx"));
    const file = found.find((name) => name.includes("int8")) ?? found[0];
    if (!file) throw new Error(`Falta *${part}*.onnx en ${dir}.`);
    return path.join(dir, file);
  };
  const tokens = files.find((name) => name.endsWith("tokens.txt"));
  if (!tokens) throw new Error(`Falta *tokens.txt en ${dir}.`);
  const { OfflineRecognizer } = await importSherpa();
  return OfflineRecognizer.createAsync({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      whisper: { encoder: pick("encoder"), decoder: pick("decoder"), language: "es", task: "transcribe" },
      tokens: path.join(dir, tokens),
      numThreads,
      provider: "cpu",
      debug: 0,
    },
  });
}

function sherpaEngine(engine: (typeof SHERPA_ENGINES)[number], numThreads: number): Engine {
  const config: VoiceBackendConfig["stt"] = { engine: "parakeet", model: "base", language: "es-AR", numThreads };
  if (engine === "parakeet") {
    const dir = process.env.SHERPA_PARAKEET_DIR || process.env.STT_MODEL_DIR;
    if (!dir) throw new Error("--engines parakeet necesita SHERPA_PARAKEET_DIR (o STT_MODEL_DIR).");
    return new SherpaParakeetSTT({ config: { ...config, parakeetDir: dir } });
  }
  const dir = process.env.SHERPA_WHISPER_DIR;
  if (!dir) throw new Error("--engines sherpa-whisper necesita SHERPA_WHISPER_DIR.");
  return new SherpaParakeetSTT({ config: { ...config, parakeetDir: dir }, loadRecognizer: sherpaWhisperLoader });
}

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

/** Memoria máxima, en MB, de los procesos de whisper que lanzó este, o de este mismo si el motor corre adentro. */
function watchMemory(inProcess = false): () => number {
  let peak = 0;
  const sample = (): void => {
    if (inProcess) {
      peak = Number(/VmHWM:\s+(\d+)/.exec(readFileSync("/proc/self/status", "utf8"))?.[1] ?? 0) / 1024;
      return;
    }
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
      threads: { type: "string", default: "2" },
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
  const numThreads = Number(values.threads);
  if (!Number.isInteger(numThreads) || numThreads < 1) throw new Error("--threads tiene que ser un entero positivo.");
  const engines = choices(values.engines, ENGINES);
  const runs: Array<{ model: string; runner: (typeof ENGINES)[number]; make: () => Engine }> = [];
  for (const runner of engines) {
    if (runner === "parakeet" || runner === "sherpa-whisper") {
      runs.push({ model: runner === "parakeet" ? "parakeet-tdt-0.6b-v3" : "sherpa", runner, make: () => sherpaEngine(runner, numThreads) });
      continue;
    }
    for (const model of choices(values.models, WHISPER_MODELS)) {
      const config: VoiceBackendConfig["stt"] = { engine: "whisper-cpp", runner, model, language: "es-AR" };
      // Sin respaldo: si el servidor falla, la medición tiene que fallar y no medir otra cosa.
      runs.push({ model, runner, make: () => (runner === "server" ? new WhisperServerSTT({ config, logger, fallback: null }) : new WhisperCppSTT({ config })) });
    }
  }
  const results = [];
  for (const { model, runner, make } of runs) {
    const stt = make();
    const inProcess = runner === "parakeet" || runner === "sherpa-whisper";
    const stopWatching = watchMemory(inProcess);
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
        loadMs: runner === "cli" ? null : loadMs,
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

  console.table(results.map(({ detail: _detail, wer, ...rest }) => ({ ...rest, wer: `${(wer * 100).toFixed(1)} %` })));
  console.log(`${phrases.length} frases, ${audioSeconds.toFixed(0)} s de audio.`);
  if (values.out) writeFileSync(values.out, `${JSON.stringify({ phrases: phrases.length, audioSeconds, results }, null, 2)}\n`);
}

await main();
