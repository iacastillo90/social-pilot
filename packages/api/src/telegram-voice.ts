import { spawn } from "node:child_process";

/** Una nota de voz más larga que esto no se transcribe (y no se descarga). */
export const VOICE_NOTE_MAX_SECONDS = 120;
/** Tamaño máximo de la nota que se descarga (Opus a 32 kbit/s da unos 500 KB en 2 minutos). */
export const VOICE_NOTE_MAX_BYTES = 2 * 1024 * 1024;
/** Frecuencia del audio que recibe la transcripción. */
export const VOICE_SAMPLE_RATE = 16_000;

/** Transcribe audio PCM de 16 bits, mono. */
export type TranscribeVoice = (pcm: Buffer, sampleRate: number, signal?: AbortSignal) => Promise<string>;

export type TelegramVoiceDeps = {
  transcribe: TranscribeVoice;
  /** Pasa la nota (OGG con Opus) a PCM de 16 kHz. Por defecto, `ffmpeg`. */
  decode?: ((audio: Buffer, signal?: AbortSignal) => Promise<Buffer>) | undefined;
};

/**
 * Pasa una nota de voz a PCM de 16 bits, 16 kHz, mono, con `ffmpeg` (o FFMPEG_BIN).
 * El audio entra y sale por tuberías: no se escribe nada en disco. Corta a los
 * VOICE_NOTE_MAX_SECONDS aunque la nota diga durar menos.
 */
export function decodeWithFfmpeg(audio: Buffer, signal?: AbortSignal, bin = process.env.FFMPEG_BIN?.trim() || "ffmpeg"): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const args = ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-t", String(VOICE_NOTE_MAX_SECONDS), "-f", "s16le", "-acodec", "pcm_s16le", "-ac", "1", "-ar", String(VOICE_SAMPLE_RATE), "pipe:1"];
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
