import { spawn } from "node:child_process";

/** Frecuencia del audio que reciben las transcripciones. */
export const SPEECH_SAMPLE_RATE = 16_000;
/** Lo más largo que se decodifica de una nota de voz. */
export const VOICE_NOTE_MAX_SECONDS = 120;

/**
 * Pasa audio comprimido (por ejemplo una nota de voz OGG con Opus) a PCM de 16 bits,
 * 16 kHz, mono, con `ffmpeg` (o FFMPEG_BIN). Entra y sale por tuberías: no se escribe
 * nada en disco. Corta a los VOICE_NOTE_MAX_SECONDS.
 */
export function decodeWithFfmpeg(audio: Buffer, signal?: AbortSignal, bin = process.env.FFMPEG_BIN?.trim() || "ffmpeg"): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const args = ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-t", String(VOICE_NOTE_MAX_SECONDS), "-f", "s16le", "-acodec", "pcm_s16le", "-ac", "1", "-ar", String(SPEECH_SAMPLE_RATE), "pipe:1"];
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"], ...(signal ? { signal } : {}) });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      if (err.length < 2000) err += chunk.toString();
    });
    child.on("error", (error: NodeJS.ErrnoException) =>
      reject(new Error(error.code === "ENOENT" ? "No encuentro ffmpeg para leer la nota de voz." : `ffmpeg: ${error.message}`)),
    );
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`ffmpeg no pudo leer la nota de voz (${code}): ${err.trim().split("\n")[0] ?? ""}`));
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(audio);
  });
}
