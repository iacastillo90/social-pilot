import { createLogger } from "@social-pilot/core";
import { createPiperTTS, createSpeechToText, loadVoiceConfig } from "@social-pilot/voice-backend";

import { MIC_RATE, resample, toBuffer, toSamples } from "./audio.js";
import type { RealEngines } from "./rig.js";
import { bargeIn, finished, gaps, open, ready, type Scenario } from "./scenarios.js";

/** Silencio que queda antes y después de lo que dice Piper. */
const QUIET = 60;

/** Desde el primer hasta el último instante con voz. */
function trim(voice: Int16Array): Int16Array {
  const first = voice.findIndex((s) => Math.abs(s) > QUIET);
  const last = voice.findLastIndex((s) => Math.abs(s) > QUIET);
  return first < 0 ? voice : voice.slice(first, last + 1);
}

/** Whisper y Piper de esta máquina, con las mismas variables que el servidor de voz (WHISPER_*, PIPER_*). */
export async function loadRealEngines(): Promise<RealEngines & { close(): Promise<void> }> {
  const config = loadVoiceConfig();
  const stt = createSpeechToText({ config: config.stt, logger: createLogger({ service: "sim", level: "error" }) });
  const tts = createPiperTTS({ config: config.tts, onError: (error) => console.error(error.message) });
  const engines: RealEngines & { close(): Promise<void> } = {
    async voice(text) {
      const chunks: Buffer[] = [];
      const { sampleRate } = await tts.speak(text, { onChunk: ({ pcm }) => chunks.push(pcm) });
      return trim(resample(toSamples(Buffer.concat(chunks)), sampleRate, MIC_RATE));
    },
    async transcribe(pcm, sampleRate, signal) {
      return (await stt.transcribeBuffer(pcm, sampleRate, signal)).text;
    },
    async speak(text, options) {
      await tts.speak(text, options);
    },
    async close() {
      await stt.cleanup();
      await tts.cleanup();
    },
  };
  try {
    // Un ensayo: carga los modelos y, si falta algo, lo dice antes de empezar.
    const pcm = toBuffer(await engines.voice("Hola."));
    await engines.transcribe(pcm, MIC_RATE, new AbortController().signal);
  } catch (error) {
    await engines.close();
    throw error;
  }
  return engines;
}

const words = (text: string): string[] =>
  text.toLowerCase().normalize("NFD").replace(/[^a-z0-9\s]/g, "").split(/\s+/).filter(Boolean);

/** Qué parte de las palabras dichas aparece en lo transcrito. */
export function understood(said: string, transcript: string): number {
  const got = new Set(words(transcript));
  const wanted = words(said);
  return wanted.filter((w) => got.has(w)).length / Math.max(1, wanted.length);
}

const ANSWER = "Mañana tienes una reunión con el equipo a las diez. Después almuerzas con Marta en el centro. A la tarde queda libre.";

/** Pocos: cada uno tarda lo que dura la conversación. */
export const REAL_SCENARIOS: Scenario[] = [
  {
    id: "real-turno",
    title: "Turno con Whisper y Piper",
    async run({ rig, check, metric }) {
      const question = "Hola, ¿qué tengo para mañana a la tarde?";
      rig.respond = async (_text, turn) => rig.write(ANSWER, turn);
      const device = await ready(rig);
      await open(rig, device);
      const voice = await device.say(question);
      await finished(rig, device, 60_000);
      const transcript = rig.transcripts.join(" ");
      check("Whisper entiende la pregunta", understood(question, transcript) >= 0.75, `«${transcript}»`);
      metric("fin de la voz → primer sonido (ms)", (device.speaker.sounds[0]?.at ?? 0) - voice.to);
      const silence = gaps(device, 0);
      metric("huecos dentro de la respuesta (ms)", silence);
      check("la respuesta se oye sin huecos", silence < 100, `${Math.round(silence)} ms`);
    },
  },
  {
    id: "real-interrupcion",
    title: "Interrupción con Whisper y Piper",
    run: (context) => bargeIn(context, () => 3000),
  },
];

/** `--wav`: lo que dice una grabación propia, de punta a punta. */
export function recordingScenario(name: string, voice: Int16Array): Scenario {
  return {
    id: "real-wav",
    title: `Grabación ${name}`,
    async run({ rig, check, metric }) {
      rig.respond = async (text, turn) => rig.write(`Entendí: ${text}`, turn);
      const device = await ready(rig);
      await open(rig, device);
      const { to } = device.play(voice);
      await rig.until("se transcribe algo", () => rig.transcripts.some(Boolean), to - rig.now + 60_000);
      await finished(rig, device, 120_000);
      metric("fin de la grabación → primer sonido (ms)", (device.speaker.sounds[0]?.at ?? 0) - to);
      check("contesta a lo que se dijo", device.speaker.sounds.length > 0, `«${rig.transcripts.join(" ")}»`);
    },
  };
}

