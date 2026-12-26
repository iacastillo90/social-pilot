import { SimDevice, type SimDeviceOptions } from "./device.js";
import { Harness } from "./harness.js";
import { Netem } from "./netem.js";
import { readFileSync } from "node:fs";

import { noise, tone } from "./wav.js";

/** Voz real en inglés de dominio público (la misma muestra que usan las pruebas de Silero). */
const speechSample = (): Buffer => readFileSync(new URL("../../packages/voice-server/tests/fixtures/jfk.pcm", import.meta.url));

/**
 * Escenarios del ESP32 simulado (fase 3 de PROMPT_ORQUESTADOR.md). Cada uno
 * levanta su servidor de voz y su red en 127.0.0.1, maneja uno o dos equipos y
 * devuelve chequeos y métricas. La voz es un tono: la simulación prueba el
 * protocolo, el ritmo y la cola, no el reconocimiento ni el eco.
 */

export type Check = { name: string; ok: boolean; detail?: string };

export type ScenarioContext = {
  harness: Harness;
  net: Netem;
  device: (overrides?: Partial<SimDeviceOptions>, waitAuth?: boolean) => Promise<SimDevice>;
  check: (name: string, ok: boolean, detail?: string) => void;
  metric: (name: string, value: number) => void;
  restartServer: () => Promise<void>;
  /** Reinicia el servidor con Silero. */
  useSilero: () => Promise<void>;
};

export type Scenario = { name: string; title: string; run: (ctx: ScenarioContext) => Promise<void> };

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Una frase: voz y el silencio que la cierra (el servidor la da por terminada a los 750 ms). */
const phrase = (ms = 600) => Buffer.concat([tone(ms), noise(900)]);

async function talk(d: SimDevice, h: Harness, heard: string, ms = 600): Promise<void> {
  d.mark();
  h.heard.push(heard);
  await d.say(phrase(ms));
}

/** Audio que llegó después del último audio_stop y antes del siguiente audio_start. */
function leakedAfterStop(d: SimDevice): boolean {
  const stop = d.timeline.findLast((e) => e.event === "audio_stop");
  if (!stop) return false;
  return d.speaker.queuedBytes(d.now()) > 0 && !d.timeline.some((e) => e.event === "audio_start" && e.t > stop.t);
}

async function interruptAt(ctx: ScenarioContext, fraction: number): Promise<void> {
  const d = await ctx.device();
  ctx.harness.brain = () => ({ text: "Respuesta larga [6s]" });
  d.wake();
  await talk(d, ctx.harness, "contame algo");
  const started = await d.waitFor("audio_start", 8000);
  // El equipo empieza a sonar al recibir; espera la parte pedida de los 6 s.
  await wait(Math.max(0, 6000 * fraction - (d.now() - started.t)));
  const spoke = d.now();
  ctx.harness.heard.push("pará");
  const say = d.say(phrase(400));
  const stop = await d.waitFor("audio_stop", 3000, spoke).catch(() => undefined);
  ctx.check("llega audio_stop", Boolean(stop));
  if (stop) {
    ctx.metric("ms hasta audio_stop", stop.t - spoke);
    ctx.check("audio_stop en menos de 300 ms desde que empieza a hablar (VAD incluido)", stop.t - spoke < 300, `${stop.t - spoke} ms`);
  }
  ctx.check("no queda audio del turno viejo en la cola", !leakedAfterStop(d));
  await say;
  const next = await d.waitFor((e) => e.event === "transcription" && e.t > spoke, 5000).catch(() => undefined);
  ctx.check("entiende lo que dijo encima", Boolean(next));
  await d.waitFor((e) => e.event === "audio_end" && e.t > spoke, 8000).catch(() => undefined);
}

export const SCENARIOS: Scenario[] = [
  {
    name: "turno-normal",
    title: "Turno normal",
    async run(ctx) {
      const d = await ctx.device();
      d.wake();
      const before = d.mark();
      await talk(d, ctx.harness, "qué hora es");
      const tr = await d.waitFor("transcription", 5000, before);
      ctx.check("transcribe la frase", tr.text === "qué hora es", String(tr.text));
      const end = await d.waitFor("audio_end", 8000, before);
      await wait(Math.max(0, d.speaker.endsAt() - d.now()) + 400);
      const metrics = d.timeline.find((e) => e.event === "metrics" && e.t >= before);
      if (metrics) ctx.metric("ms hasta el primer audio (servidor)", Number(metrics.firstAudioMs));
      ctx.check("audio_end llega", Boolean(end));
      ctx.check("sin huecos en la reproducción", d.speaker.stats.underruns === 0, `${d.speaker.stats.underruns}`);
      ctx.check("sin audio descartado", d.speaker.stats.droppedMs === 0);
      ctx.check("vuelve a escuchar", d.serverState === "listening", d.serverState);
      ctx.check("LED verde al escuchar de nuevo", d.led === "verde", d.led);
    },
  },
  { name: "interrupcion-inicio", title: "Interrupción al inicio", run: (ctx) => interruptAt(ctx, 0.1) },
  { name: "interrupcion-mitad", title: "Interrupción a la mitad", run: (ctx) => interruptAt(ctx, 0.5) },
  { name: "interrupcion-final", title: "Interrupción al final", run: (ctx) => interruptAt(ctx, 0.9) },
  {
    name: "ruido-sin-voz",
    title: "Ruido sin voz",
    async run(ctx) {
      // Con Silero, el detector de producción: ruido fuerte sin voz, y después voz real.
      await ctx.useSilero();
      const d = await ctx.device();
      d.wake();
      await d.say(noise(3000, 16000, 1500, 99));
      await wait(500);
      ctx.check("no transcribe ruido de fondo", ctx.harness.transcriptions === 0, `${ctx.harness.transcriptions}`);
      ctx.check("sigue escuchando", d.serverState === "listening", d.serverState);
      d.mark();
      ctx.harness.heard.push("and so my fellow americans");
      await d.say(Buffer.concat([speechSample(), noise(1000)]));
      const tr = await d.waitFor("transcription", 5000).catch(() => undefined);
      ctx.check("con voz real sí transcribe", Boolean(tr));
    },
  },
  {
    name: "silencio",
    title: "Silencio",
    async run(ctx) {
      const d = await ctx.device();
      d.wake();
      await wait(3000);
      ctx.check("no transcribe nada", ctx.harness.transcriptions === 0);
      ctx.check("sin respuesta", !d.timeline.some((e) => e.event === "audio_start"));
    },
  },
  {
    name: "pausa-larga",
    title: "Frase con pausa larga",
    async run(ctx) {
      const d = await ctx.device();
      d.wake();
      ctx.harness.heard.push("anotá comprar pan y leche");
      // Pausa de 500 ms: más que una pausa (350 ms), menos que el fin de turno (750 ms).
      await d.say(Buffer.concat([tone(700), noise(500), tone(700), noise(900)]));
      await d.waitFor("transcription", 5000);
      ctx.check("una sola frase", ctx.harness.transcriptions === 1, `${ctx.harness.transcriptions}`);
      const ms = ((ctx.harness.utteranceBytes[0] ?? 0) / 2 / 16000) * 1000;
      ctx.metric("ms de audio en la frase", Math.round(ms));
      ctx.check("incluye las dos partes", ms >= 1800, `${Math.round(ms)} ms`);
    },
  },
  {
    name: "boton-aprobar-rechazar",
    title: "Aprobar y rechazar con el botón",
    async run(ctx) {
      const h = ctx.harness;
      h.brain = (_heard, { confirmation }) =>
        confirmation === "approve"
          ? { text: "Publicado." }
          : confirmation === "reject"
            ? { text: "No lo publico." }
            : { text: "¿Lo publico? Apretá Aprobar.", events: [{ type: "confirmation_required", id: "c1", tool: "social_publish", args: {} }] };
      const d = await ctx.device();
      d.wake();
      await talk(d, h, "publicá el post");
      await d.waitFor("confirmation_required", 5000);
      ctx.check("LED magenta mientras pide permiso", d.led === "magenta parpadeando", d.led);
      await d.waitFor("audio_end", 8000);
      d.mark();
      d.pressApprove();
      const ok = await d.waitFor((e) => e.event === "response_text" && e.text === "Publicado.", 5000).catch(() => undefined);
      ctx.check("Aprobar confirma", Boolean(ok));
      await d.waitFor("audio_end", 8000);
      await talk(d, h, "publicá otro");
      await d.waitFor("confirmation_required", 5000);
      await d.waitFor("audio_end", 8000);
      d.mark();
      d.pressReject();
      const no = await d.waitFor((e) => e.event === "response_text" && e.text === "No lo publico.", 5000).catch(() => undefined);
      ctx.check("Rechazar rechaza", Boolean(no));
      await d.waitFor("audio_end", 8000);
      d.sleep();
      await wait(1500);

      // Cola de aprobación: el equipo la dice, y mantener apretado decide.
      d.mark();
      h.addPending("a1", "una publicación en LinkedIn");
      await d.waitFor((e) => e.event === "announce" && String(e.id).startsWith("pending:"), 5000);
      await d.waitFor("audio_end", 8000);
      await wait(Math.max(0, d.speaker.endsAt() - d.now()) + 400);
      ctx.check("LED ámbar parpadeando con algo en la cola", d.led === "ámbar parpadeando", d.led);
      const action = d.pending.action!;
      d.pressApprove(true);
      d.pressApprove(true); // doble pulsación: el equipo ya la olvidó
      // Y si un equipo con un fallo mandara la decisión dos veces, el servidor tampoco la repite.
      d.sendRaw({ type: "decide_pending", id: action.id, decision: "approve", payloadHash: action.payloadHash });
      const result = await d.waitFor((e) => e.event === "pending_result" && e.status === "executed", 8000).catch(() => undefined);
      ctx.check("aprobar una vez aunque se apriete dos", h.decisions.length === 1, `${h.decisions.length} decisiones`);
      ctx.check("oye el resultado", Boolean(result));
    },
  },
  {
    name: "fin-por-silencio",
    title: "Cierra la conversación tras unos segundos en silencio",
    async run(ctx) {
      const d = await ctx.device({ followupMs: 2000 });
      d.wake();
      await talk(d, ctx.harness, "gracias");
      await d.waitFor("audio_end", 8000);
      const slept = await d.waitFor("sleep", 6000).catch(() => undefined);
      ctx.check("vuelve a esperar la palabra de activación", Boolean(slept));
      ctx.check("LED azul tenue", d.led === "azul tenue", d.led);
      ctx.check("cara dormida", d.face === "dormida", String(d.face));
    },
  },
  {
    name: "pedir-volumen",
    title: "Pedir volumen",
    async run(ctx) {
      ctx.harness.brain = (heard) =>
        heard.includes("volumen") ? { text: "Listo, bajé el volumen a 30.", tool: { name: "device_set_volume", args: { level: 30 } } } : { text: "¿Qué?" };
      const d = await ctx.device({ volume: 80 });
      d.wake();
      await talk(d, ctx.harness, "bajá el volumen a 30");
      await d.waitFor("device_command", 5000);
      ctx.check("el equipo queda en 30", d.volume === 30, `${d.volume}`);
      await d.waitFor("audio_end", 8000);
      ctx.check("responde después de cambiarlo", d.timeline.some((e) => e.event === "response_text"));
    },
  },
  {
    name: "recordatorio-sin-red",
    title: "Recordatorio sin red y reconexión sin repetirlo",
    async run(ctx) {
      const h = ctx.harness;
      const d = await ctx.device();
      const id = h.addReminder("tomar-agua", "tomar agua", 2500);
      await d.waitFor((e) => e.event === "reminders" && Number(e.count) > 0, 3000);
      ctx.net.cut();
      const chime = await d.waitFor("chime", 6000).catch(() => undefined);
      ctx.check("suena sin conexión", Boolean(chime));
      ctx.check("LED amarillo y campanita", chime?.led === "amarillo pulsando" && chime.face === "recordatorio", `${String(chime?.led)} / ${String(chime?.face)}`);
      ctx.check("lo guarda para contarlo", d.fired.includes(id));
      await wait(500);
      d.mark();
      ctx.net.restore();
      await d.waitFor("auth_ok", 5000);
      const notice = await d.waitFor((e) => e.event === "announce", 5000).catch(() => undefined);
      ctx.check("al volver, el servidor lo sabe", h.firedCalls.length === 1 && h.firedCalls[0]?.[0]?.reminderId === "tomar-agua");
      ctx.check("lo dice una vez", Boolean(notice) && String(notice?.text).includes("tomar agua"), String(notice?.text));
      ctx.net.cut();
      await wait(300);
      d.mark();
      ctx.net.restore();
      await d.waitFor("auth_ok", 5000);
      await wait(1000);
      ctx.check("no lo repite al reconectar otra vez", h.firedCalls.length === 1, `${h.firedCalls.length}`);
    },
  },
  {
    name: "caida-servidor",
    title: "Caída del servidor mientras habla",
    async run(ctx) {
      ctx.harness.brain = () => ({ text: "Una respuesta [8s]" });
      const d = await ctx.device();
      d.wake();
      await talk(d, ctx.harness, "contame");
      await d.waitFor("audio_start", 8000);
      await wait(2000);
      d.mark();
      await ctx.harness.stop();
      await d.waitFor("disconnected", 3000);
      ctx.check("LED rojo respirando sin servidor", d.led === "rojo respirando", d.led);
      const left = d.speaker.endsAt() - d.now();
      ctx.metric("ms que sigue sonando lo recibido", Math.max(0, Math.round(left)));
      ctx.check("lo recibido cabe en el adelanto (≤ 400 ms + un trozo)", left <= 600, `${Math.round(left)} ms`);
      await wait(1000);
      d.mark();
      await ctx.restartServer();
      const back = await d.waitFor("auth_ok", 8000).catch(() => undefined);
      ctx.check("se reconecta solo", Boolean(back));
      d.wake();
      await talk(d, ctx.harness, "seguís ahí");
      ctx.check("conversa de nuevo", Boolean(await d.waitFor("audio_start", 8000).catch(() => undefined)));
    },
  },
  {
    name: "token-revocado",
    title: "Token revocado",
    async run(ctx) {
      const d = await ctx.device({ reconnectRejectedMs: 60000 });
      ctx.harness.revoke("token-esp32-01");
      d.mark();
      ctx.net.cut();
      await wait(200);
      ctx.net.restore();
      const err = await d.waitFor("auth_error", 5000).catch(() => undefined);
      ctx.check("el servidor lo rechaza", Boolean(err));
      await wait(300);
      ctx.check("LED rojo fijo", d.led === "rojo fijo", d.led);
      const tries = d.connections;
      await wait(3000);
      ctx.check("no reintenta en seguida", d.connections === tries, `${d.connections - tries} intentos de más`);
    },
  },
  {
    name: "token-invalido",
    title: "Token inválido desde el principio",
    async run(ctx) {
      const d = await ctx.device({ token: "otro-token", reconnectRejectedMs: 60000 }, false);
      const err = await d.waitFor("auth_error", 5000).catch(() => undefined);
      ctx.check("auth_error", Boolean(err));
      ctx.check("no abre conversación", !d.authenticated);
    },
  },
  {
    name: "red-lenta-y-partida",
    title: "Latencia, jitter y mensajes partidos",
    async run(ctx) {
      ctx.net.set({ latencyMs: 60, jitterMs: 40, fragmentBytes: 97 });
      ctx.harness.brain = () => ({ text: "Respuesta [5s]" });
      const d = await ctx.device();
      d.wake();
      await talk(d, ctx.harness, "hola");
      await d.waitFor("audio_end", 10000);
      await wait(Math.max(0, d.speaker.endsAt() - d.now()) + 300);
      ctx.check("la respuesta suena entera", d.speaker.stats.droppedMs === 0 && d.speaker.render(d.now()).length > 0);
      ctx.metric("huecos", d.speaker.stats.underruns);
      ctx.check("a lo sumo un hueco con 40 ms de jitter", d.speaker.stats.underruns <= 1, `${d.speaker.stats.underruns}`);
    },
  },
  {
    name: "respuesta-60s",
    title: "Respuesta de 60 s",
    async run(ctx) {
      ctx.harness.brain = () => ({ text: "Un cuento largo [60s]" });
      const d = await ctx.device();
      d.wake();
      await talk(d, ctx.harness, "contame un cuento");
      const start = await d.waitFor("audio_start", 8000);
      await d.waitFor("audio_end", 70000);
      await wait(Math.max(0, d.speaker.endsAt() - d.now()) + 300);
      const played = d.speaker.endsAt() - start.t;
      ctx.metric("ms reproducidos", Math.round(played));
      ctx.metric("KB máximos en la cola", Math.round(d.speaker.stats.maxQueuedBytes / 1024));
      ctx.check("suena los 60 s", played >= 59500, `${Math.round(played)} ms`);
      ctx.check("sin huecos", d.speaker.stats.underruns === 0, `${d.speaker.stats.underruns}`);
      ctx.check("la cola nunca pasa de ~0,6 s de audio", d.speaker.stats.maxQueuedBytes <= 0.6 * 22050 * 2, `${d.speaker.stats.maxQueuedBytes} B`);
    },
  },
  {
    name: "dos-dispositivos",
    title: "Dos dispositivos a la vez",
    async run(ctx) {
      ctx.harness.brain = (_heard, { deviceId }) => ({ text: `Hola ${deviceId}` });
      ctx.harness.addDevice("token-esp32-02", "esp32-02");
      const a = await ctx.device();
      const b = await ctx.device({ token: "token-esp32-02", deviceId: "esp32-02" });
      a.wake();
      b.wake();
      ctx.harness.heard.push("uno", "dos");
      await Promise.all([a.say(phrase()), b.say(phrase())]);
      const [ra, rb] = await Promise.all([a.waitFor("response_text", 8000), b.waitFor("response_text", 8000)]);
      ctx.check("cada uno recibe su respuesta", ra.text === "Hola esp32-01" && rb.text === "Hola esp32-02", `${String(ra.text)} / ${String(rb.text)}`);
      await Promise.all([a.waitFor("audio_end", 8000), b.waitFor("audio_end", 8000)]);
      ctx.check("los dos suenan", a.binaryChunks > 0 && b.binaryChunks > 0);
    },
  },
];
