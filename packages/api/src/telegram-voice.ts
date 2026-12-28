import { decodeWithFfmpeg, SPEECH_SAMPLE_RATE, TRANSCRIBE_TICKET_SUBJECT, VOICE_NOTE_MAX_SECONDS, createAccessTicket } from "@social-pilot/core";

export { decodeWithFfmpeg, VOICE_NOTE_MAX_SECONDS };

/** Tamaño máximo de la nota que se descarga (Opus a 32 kbit/s da unos 500 KB en 2 minutos). */
export const VOICE_NOTE_MAX_BYTES = 2 * 1024 * 1024;
/** Frecuencia del audio que recibe la transcripción. */
export const VOICE_SAMPLE_RATE = SPEECH_SAMPLE_RATE;

/** Transcribe audio PCM de 16 bits, mono. */
export type TranscribeVoice = (pcm: Buffer, sampleRate: number, signal?: AbortSignal) => Promise<string>;

/** Lo que el bot necesita para entender notas de voz: el archivo tal cual llega, y el texto. */
export type TelegramVoiceDeps = {
  transcribeNote: (audio: Buffer, signal?: AbortSignal) => Promise<string>;
};

/** Transcripción en este proceso: `ffmpeg` (o `decode`) a PCM de 16 kHz y después `transcribe`. */
export function localVoiceTranscriber(
  transcribe: TranscribeVoice,
  decode: (audio: Buffer, signal?: AbortSignal) => Promise<Buffer> = decodeWithFfmpeg,
): TelegramVoiceDeps {
  return { transcribeNote: async (audio, signal) => transcribe(await decode(audio, signal), VOICE_SAMPLE_RATE, signal) };
}

/**
 * Transcripción en el servidor de voz (`POST /transcribe`), que tiene Whisper y
 * `ffmpeg`. Cada pedido lleva un pase corto firmado con el secreto compartido
 * (VOICE_AUTH_TOKEN o voice.token), nunca el secreto.
 */
export function remoteVoiceTranscriber(options: {
  url: string;
  secret: () => Promise<string>;
  fetchFn?: typeof fetch | undefined;
  now?: () => number;
}): TelegramVoiceDeps {
  const fetchFn = options.fetchFn ?? fetch;
  return {
    async transcribeNote(audio, signal) {
      const { ticket } = createAccessTicket(await options.secret(), TRANSCRIBE_TICKET_SUBJECT, 60_000, (options.now ?? Date.now)());
      let response: Response;
      try {
        response = await fetchFn(options.url, {
          method: "POST",
          headers: { Authorization: `Bearer ${ticket}`, "Content-Type": "application/octet-stream" },
          body: new Uint8Array(audio),
          ...(signal ? { signal } : {}),
        });
      } catch {
        throw new Error("No pude hablar con el servidor de voz para transcribir la nota.");
      }
      if (!response.ok) throw new Error(`El servidor de voz no pudo transcribir la nota (${response.status}).`);
      const body = (await response.json().catch(() => ({}))) as { text?: unknown };
      return typeof body.text === "string" ? body.text : "";
    },
  };
}
