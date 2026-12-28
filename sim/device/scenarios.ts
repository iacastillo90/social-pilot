import type { SimDevice } from "./rig.js";
import { Rig, type RigOptions } from "./rig.js";

export type Check = { name: string; ok: boolean; detail?: string };
export type Context = {
  rig: Rig;
  /** Anota una comprobación; sigue aunque falle, para ver todas. */
  check(name: string, ok: boolean, detail?: string): void;
  metric(name: string, value: number): void;
};
export type Scenario = { id: string; title: string; run(context: Context): Promise<void> };

const LONG = "Mañana tienes una reunión con el equipo a las diez. Después almuerzas con Marta en el centro. A la tarde queda libre para terminar el informe.";
const BARGE_IN_MS = 300;

/** Enciende un equipo y espera a que quede listo. */
export async function ready(rig: Rig, name?: string): Promise<SimDevice> {
  const device = await rig.device(name);
  await rig.until("el equipo queda esperando", () => device.mode === "esperando");
  return device;
}

export async function open(rig: Rig, device: SimDevice): Promise<void> {
  device.wake();
  await rig.until("escucha", () => device.mode === "escuchando", 1000);
}

/** Espera a que termine de sonar y vuelva a escuchar. */
export async function finished(rig: Rig, device: SimDevice, maxMs = 30_000): Promise<void> {
  await rig.until("empieza a hablar", () => device.mode === "hablando");
  await rig.until("termina de hablar", () => device.mode === "escuchando" || device.mode === "esperando", maxMs);
}

/** Milisegundos de silencio dentro de una respuesta. */
export function gaps(device: SimDevice, from: number, to = Infinity): number {
  const heard = device.speaker.sounds
    .map((s) => ({ from: s.at, to: s.at + (s.samples.length * 1000) / s.rate }))
    .filter((s) => s.to > from && s.from < to);
  return heard.slice(1).reduce((sum, s, i) => sum + Math.max(0, s.from - (heard[i]?.to ?? s.from)), 0);
}

/** Cuántas veces sonó la campana (cada una son varias notas seguidas). */
function bells(device: SimDevice): number {
  const notes = device.heard().filter((h) => h.tone === -1);
  return notes.filter((h, i) => h.from - (notes[i - 1]?.to ?? -Infinity) > 2000).length;
}

function soundingMs(device: SimDevice, from: number, to = Infinity): number {
  return device.speaker.sounds.reduce((sum, s) => {
    const end = s.at + (s.samples.length * 1000) / s.rate;
    return sum + Math.max(0, Math.min(end, to) - Math.max(s.at, from));
  }, 0);
}

function said(context: Context, name: string, expected: string): void {
  const got = context.rig.transcripts.filter(Boolean).join(" ");
  context.check(name, got === expected, `se transcribió «${got}»`);
}

/** Habla encima cuando ya sonaron `afterMs` de la respuesta y mide cuánto tarda en callarse. */
export async function bargeIn(context: Context, when: (total: number) => number): Promise<void> {
  const { rig, check, metric } = context;
  const real = rig.options.real !== undefined;
  let turns = 0;
  rig.respond = async (_text, turn) => rig.write(turns++ === 0 ? LONG : "Está bien, lo dejo ahí.", turn);
  const device = await ready(rig);
  await open(rig, device);
  await device.say("qué tengo para mañana");
  await rig.until("empieza a sonar", () => device.speaker.end > 0, 60_000);
  const start = device.speaker.sounds[0]?.at ?? 0;
  await rig.wait(Math.max(0, when(LONG.length * 70) - (rig.now - start)));
  const oldTones = new Set(rig.spoken.map((s) => s.tone));
  const voice = await device.say("mejor no sigas");
  await rig.until("llega audio_stop", () => device.messages("audio_stop").length > 0, 5000);
  const stop = device.messages("audio_stop")[0]?.ms ?? 0;
  await rig.wait(100);
  const silent = device.speaker.end;
  metric("interrupción: voz → orden de callar (ms)", stop - voice.from);
  metric("interrupción: voz → silencio (ms)", silent - voice.from);
  check(`el servidor manda callar en menos de ${BARGE_IN_MS} ms`, stop - voice.from < BARGE_IN_MS, `${Math.round(stop - voice.from)} ms`);
  check("el parlante calla enseguida", silent - stop <= 60, `${Math.round(silent - stop)} ms después de la orden`);
  await rig.until("contesta a lo nuevo", () => rig.spoken.some((s) => s.text.startsWith("Está bien")), 60_000);
  await rig.until("se oye la respuesta nueva", () => device.speaker.end > silent, 30_000);
  await finished(rig, device);
  if (real) return; // Los tonos y las palabras exactas solo existen con el TTS y el STT falsos.
  check("no vuelve a sonar la respuesta vieja", !device.heard().some((h) => h.from > silent && oldTones.has(h.tone)));
  said(context, "se entiende lo que se dijo encima, desde la primera palabra", "qué tengo para mañana mejor no sigas");
}

export const SCENARIOS: Scenario[] = [
  {
    id: "turno-normal",
    title: "Turno normal",
    async run(context) {
      const { rig, check, metric } = context;
      const device = await ready(rig);
      check("la pantalla muestra una cara", (device.screens.at(-1)?.screen.filter((b) => b !== 0).length ?? 0) > 20);
      await open(rig, device);
      const voice = await device.say("hola qué hora es");
      await finished(rig, device);
      said(context, "se transcribe completo", "hola qué hora es");
      const heard = device.heard();
      metric("fin de la voz → primer sonido (ms)", (heard[0]?.from ?? 0) - voice.to);
      check("se oye la respuesta entera", Math.abs(soundingMs(device, 0) - (rig.spoken[0]?.ms ?? 0)) < 5, `${Math.round(soundingMs(device, 0))} de ${rig.spoken[0]?.ms} ms`);
      check("sin huecos", gaps(device, 0) === 0);
      const order = device.modes.map((m) => m.mode).join(" → ");
      check("las luces siguen el turno", order.endsWith("esperando → escuchando → pensando → hablando → escuchando"), order);
      await rig.until("se cierra la conversación sola", () => device.mode === "esperando", 10_000);
      check("el volumen se aplica", Math.abs((heard[0]?.peak ?? 0) - 4900) < 60, `pico ${heard[0]?.peak}`);
    },
  },
  { id: "interrupcion-inicio", title: "Interrupción al principio de la respuesta", run: (c) => bargeIn(c, () => 200) },
  { id: "interrupcion-mitad", title: "Interrupción a la mitad", run: (c) => bargeIn(c, (total) => total / 2) },
  { id: "interrupcion-final", title: "Interrupción en la última palabra", run: (c) => bargeIn(c, (total) => total - 700) },
  {
    id: "ruido-sin-voz",
    title: "Ruido sin voz",
    async run({ rig, check }) {
      const device = await ready(rig);
      await open(rig, device);
      device.mic.knocks(rig.now, 20_000);
      device.mic.hiss(rig.now, 20_000, 1500);
      await rig.wait(20_000);
      check("no se inventa ningún turno", device.messages("transcription").length === 0 && rig.spoken.length === 0);
    },
  },
  {
    id: "silencio",
    title: "Silencio después de activarlo",
    async run({ rig, check, metric }) {
      const device = await ready(rig);
      await open(rig, device);
      const start = rig.now;
      await rig.until("se cierra sola", () => device.mode === "esperando", 10_000);
      metric("silencio → cierra la conversación (ms)", rig.now - start);
      check("cierra a los 8 s", Math.abs(rig.now - start - 8000) <= 200, `${rig.now - start} ms`);
      check("apaga el micrófono", device.sent.at(-1)?.message.type === "audio_end");
      check("no responde nada", rig.spoken.length === 0);
    },
  },
  {
    id: "pausa-larga",
    title: "Frase con una pausa larga en el medio",
    async run(context) {
      const { rig, check } = context;
      const asked: string[] = [];
      rig.respond = async (text, turn) => {
        asked.push(text);
        await rig.clock.sleep(1500, turn.signal);
        return rig.write("Listo, anotado.", turn);
      };
      const device = await ready(rig);
      await open(rig, device);
      const first = await device.say("anota que mañana");
      await rig.wait(first.to + 1200 - rig.now);
      await device.say("compro pan y leche");
      await finished(rig, device);
      check("la segunda parte se suma a la primera", asked.at(-1) === "anota que mañana compro pan y leche", asked.join(" | "));
      check("contesta una sola vez", rig.spoken.length === 1);
    },
  },
  {
    id: "boton-aprobar",
    title: "Aprobar una publicación con el botón",
    async run({ rig, check, metric }) {
      const device = await ready(rig);
      await rig.actions.draftPost({ text: "Hola desde la simulación", visibility: "PUBLIC", network: "facebook" });
      await rig.until("la acción aparece", () => device.mode === "hablando", 3000);
      await rig.wait(500);
      await device.press("aprobar", 1700);
      await rig.wait(1000);
      check("apretar antes de oírla completa no publica", rig.published.length === 0);
      await rig.until("la vuelve a decir entera", () => device.mode === "acción en cola", 30_000);
      const pressed = rig.now;
      await device.press("aprobar", 1700);
      await rig.until("se publica", () => rig.published.length > 0, 5000);
      metric("apretar → publicado (ms)", rig.now - pressed);
      await rig.until("dice el resultado", () => device.heard().some((h) => h.text.includes("se publicó")), 10_000);
      await rig.wait(20_000);
      check("sale una sola vez", rig.published.length === 1, `${rig.published.length}`);
      check("dice el resultado una sola vez", rig.spoken.filter((s) => s.text.includes("se publicó")).length === 1);
      check("queda esperando", device.mode === "esperando", device.mode);
    },
  },
  {
    id: "boton-rechazar",
    title: "Rechazar una publicación y un pedido con el botón",
    async run({ rig, check }) {
      const device = await ready(rig);
      await rig.actions.draftPost({ text: "Esto no va", visibility: "PUBLIC", network: "facebook" });
      await rig.until("la dice entera", () => device.mode === "acción en cola", 30_000);
      await device.press("rechazar", 1700);
      await rig.wait(3000);
      check("no se publica", rig.published.length === 0);
      check("queda rechazada", (await rig.approvals.list("rejected")).length === 1);
      check("deja de ofrecerla", device.mode === "esperando", device.mode);

      const decisions: string[] = [];
      rig.respond = async (_text, turn) => {
        if (turn.confirmation) decisions.push(turn.confirmation);
        else turn.onEvent?.({ type: "confirmation_required", id: "1", tool: "delete_note", args: { id: "nota_1" } } as never);
        return rig.write(turn.confirmation ? "No la borro." : "¿Borro la nota?", turn);
      };
      await open(rig, device);
      await device.say("borra la nota");
      await rig.until("pide permiso", () => device.mode === "pide permiso");
      await device.press("rechazar", 100);
      await rig.until("contesta", () => rig.spoken.some((s) => s.text === "No la borro."));
      check("el pedido de la conversación llega como rechazo", decisions.join() === "reject", decisions.join());
    },
  },
  {
    id: "volumen",
    title: "Pedir el volumen por voz",
    async run({ rig, check }) {
      rig.respond = async (text, turn) => {
        if (!text.includes("volumen")) return rig.write("Claro.", turn);
        const result = await turn.tools?.callTool("device_set_volume", { level: 30 });
        return rig.write(result === '{"volume":30}' ? "Volumen al treinta." : `Falló: ${result}`, turn);
      };
      const device = await ready(rig);
      await open(rig, device);
      await device.say("baja el volumen");
      await finished(rig, device);
      check("el equipo cambia el volumen", device.volume === 30 || device.heard().at(-1)?.text === "Volumen al treinta.");
      const peak = device.heard().at(-1)?.peak ?? 0;
      check("la respuesta ya suena más bajo", Math.abs(peak - 900) < 30, `pico ${peak}; antes, 4900`);
      await device.powerCycle();
      await rig.until("vuelve", () => device.mode === "esperando", 10_000);
      await open(rig, device);
      await device.say("hola");
      await finished(rig, device);
      check("sigue igual después de un corte de luz", Math.abs((device.heard().at(-1)?.peak ?? 0) - 900) < 30);
    },
  },
  {
    id: "recordatorio-sin-red",
    title: "Recordatorio con el servidor caído y reconexión",
    async run({ rig, check, metric }) {
      const due = new Date(rig.clock.wallNow() + 30_000).toISOString();
      await rig.planner.reminders.create({ text: "Tomar agua", at: due });
      const device = await ready(rig);
      await rig.wait(3000);
      await rig.stopServer();
      const at = Date.parse(due) - rig.clock.epoch;
      await rig.until("suena la campana", () => device.heard().some((h) => h.tone === -1), 40_000);
      metric("hora del recordatorio → campana (ms)", (device.heard()[0]?.from ?? 0) - at);
      check("suena a la hora", Math.abs((device.heard()[0]?.from ?? 0) - at) < 1500);
      check("luces y campanita de recordatorio", device.mode === "recordatorio" && device.bell);
      await rig.wait(10_000);
      await rig.startServer();
      await rig.until("lo cuenta al volver", () => device.heard().some((h) => h.text.includes("Tomar agua")), 15_000);
      await rig.wait(90_000);
      const spoken = rig.spoken.filter((s) => s.text.includes("Tomar agua"));
      check("lo dice una sola vez", spoken.length === 1, spoken.map((s) => s.text).join(" | "));
      check("la campana suena una sola vez", bells(device) === 1);
      check("se apaga la campanita", !device.bell);
    },
  },
  {
    id: "recordatorio-corte-mudo",
    title: "El Wi-Fi se corta sin aviso justo antes de un recordatorio",
    async run({ rig, check, metric }) {
      const due = new Date(rig.clock.wallNow() + 30_000).toISOString();
      await rig.planner.reminders.create({ text: "Apagar el horno", at: due });
      const device = await ready(rig);
      await rig.until("faltan 5 s", () => rig.now >= 25_000, 30_000);
      device.cutLink();
      await rig.wait(120_000);
      const bell = device.heard().find((h) => h.tone === -1);
      if (bell) metric("hora del recordatorio → campana con corte mudo (ms)", bell.from - (Date.parse(due) - rig.clock.epoch));
      check("suena aunque el servidor crea que ya lo dijo", bell !== undefined && bell.from < 70_000, bell ? `a los ${Math.round(bell.from)} ms` : "nunca sonó");
      device.restoreLink();
      await rig.until("lo cuenta al volver", () => device.heard().some((h) => h.text.includes("Apagar el horno")), 20_000);
      await rig.wait(60_000);
      check("la campana suena una sola vez", bells(device) === 1);
      check("lo dice una sola vez en el equipo", new Set(device.heard().filter((h) => h.text.includes("Apagar")).map((h) => Math.round(h.from / 20_000))).size === 1);
    },
  },
  {
    id: "recordatorio-otro-aviso",
    title: "La red se corta mientras el servidor dice otra cosa, justo antes de un recordatorio",
    async run({ rig, check }) {
      await rig.planner.reminders.create({ text: "Apagar el horno", at: new Date(rig.clock.wallNow() + 60_000).toISOString() });
      const device = await ready(rig);
      await rig.wait(56_000 - rig.now);
      await rig.actions.draftPost({ text: "Hola", visibility: "PUBLIC", network: "facebook" });
      await rig.until("el servidor anuncia la acción", () => device.messages("announce").length > 0);
      device.cutLink();
      await rig.wait(60_000);
      check("suena la campana", bells(device) === 1, `${bells(device)}`);
      device.restoreLink();
      await rig.until("lo cuenta al volver", () => device.heard().some((h) => h.text.includes("Apagar el horno")), 60_000);
    },
  },
  {
    id: "recordatorio-a-medias",
    title: "La red se corta apenas el servidor empieza a decir el recordatorio",
    async run({ rig, check }) {
      await rig.planner.reminders.create({ text: "Apagar el horno", at: new Date(rig.clock.wallNow() + 30_000).toISOString() });
      const device = await ready(rig);
      await rig.until("el servidor lo anuncia", () => device.messages("announce").length > 0, 60_000);
      device.cutLink();
      await rig.wait(60_000);
      check("suena la campana", bells(device) === 1, `${bells(device)}`);
      device.restoreLink();
      await rig.until("lo cuenta al volver", () => device.heard().some((h) => h.text.includes("Apagar el horno")), 60_000);
    },
  },
  {
    id: "recordatorio-normal",
    title: "Recordatorio con todo conectado",
    async run({ rig, check }) {
      await rig.planner.reminders.create({ text: "Tomar agua", at: new Date(rig.clock.wallNow() + 30_000).toISOString() });
      const device = await ready(rig);
      await rig.until("lo dice", () => device.heard().some((h) => h.text === "Recordatorio: Tomar agua"), 60_000);
      await rig.until("termina", () => device.mode === "esperando");
      await rig.wait(1000);
      await rig.stopServer();
      await rig.wait(60_000);
      check("si después se corta la red, no suena otra vez", bells(device) === 0, `${bells(device)}`);
    },
  },
  {
    id: "aprobar-en-conversacion",
    title: "El asistente pide permiso y se responde con el botón",
    async run({ rig, check }) {
      const decisions: string[] = [];
      rig.respond = async (_text, turn) => {
        if (turn.confirmation) decisions.push(turn.confirmation);
        else turn.onEvent?.({ type: "confirmation_required", id: "1", tool: "delete_note", args: { id: "nota_1" } } as never);
        return rig.write(turn.confirmation ? "Listo." : "¿Borro la nota?", turn);
      };
      const device = await ready(rig);
      await open(rig, device);
      await device.say("borra la nota");
      await rig.until("pide permiso", () => device.mode === "pide permiso");
      check("no decide nada solo", decisions.length === 0);
      await device.press("aprobar", 100);
      await rig.until("contesta", () => rig.spoken.some((s) => s.text === "Listo."));
      check("llega como aprobación, una vez", decisions.join() === "approve", decisions.join());
    },
  },
  {
    id: "cancelar-en-atasco",
    title: "La persona cancela mientras la red está atascada",
    async run({ rig, check }) {
      const device = await ready(rig);
      await open(rig, device);
      const voice = await device.say("publica esto ahora mismo");
      await rig.wait(voice.from + 300 - rig.now);
      device.cutLink();
      await rig.wait(100);
      await device.press("rechazar", 1700);
      device.restoreLink();
      await rig.wait(5000);
      check("no contesta a lo cancelado", rig.spoken.length === 0, rig.spoken.map((s) => s.text).join(" | "));
      check("queda esperando, con la misma conexión", device.mode === "esperando" && device.connects === 1, `${device.mode}, ${device.connects}`);
    },
  },
  {
    id: "reinicio-en-conversacion",
    title: "El servidor se reinicia con el micrófono abierto",
    async run({ rig, check }) {
      const device = await ready(rig);
      await open(rig, device);
      await rig.stopServer();
      await rig.wait(1000);
      await rig.startServer();
      await rig.until("vuelve", () => device.mode === "esperando", 5000);
      await device.say("esto no va para el asistente");
      await rig.wait(5000);
      check("el micrófono no quedó abierto", rig.transcripts.length === 0 && device.mode === "esperando", rig.transcripts.join(" | "));
    },
  },
  {
    id: "caida-del-servidor",
    title: "El servidor se cae mientras habla",
    async run({ rig, check, metric }) {
      rig.respond = async (_text, turn) => rig.write(LONG, turn);
      const device = await ready(rig);
      await open(rig, device);
      await device.say("qué tengo para mañana");
      await rig.until("empieza a hablar", () => device.mode === "hablando");
      await rig.wait(1500);
      const down = rig.now;
      await rig.stopServer();
      await rig.until("lo muestra", () => device.mode === "sin conexión", 1000);
      await rig.wait(10_000);
      check("se calla", device.speaker.end - down < 100, `${Math.round(device.speaker.end - down)} ms después`);
      check("sigue intentando", device.connects >= 4, `${device.connects} intentos`);
      await rig.startServer();
      const back = rig.now;
      await rig.until("vuelve solo", () => device.mode === "esperando", 5000);
      metric("servidor disponible → equipo listo (ms)", rig.now - back);
      const before = rig.spoken.length;
      await open(rig, device);
      await device.say("hola");
      await finished(rig, device);
      check("se puede seguir conversando", rig.spoken.length > before);
    },
  },
  {
    id: "token-revocado",
    title: "Se borra el equipo en el panel",
    async run({ rig, check, metric }) {
      const device = await ready(rig);
      await rig.revoke(device);
      const revoked = rig.now;
      await rig.until("lo desconecta", () => device.mode === "token rechazado", 20_000);
      metric("borrar el equipo → desconectado (ms)", rig.now - revoked);
      const before = device.connects;
      device.wake();
      await rig.wait(30_000);
      check("ya no puede hablar con el asistente", rig.transcripts.length === 0 && device.mode === "token rechazado");
      check("no insiste cada 3 s", device.connects - before <= 1, `${device.connects - before} intentos en 30 s`);
      await rig.wait(120_000);
      check("sigue rechazado un intento por minuto", device.connects - before <= 3 && device.mode === "token rechazado", `${device.connects - before} intentos en 150 s`);
    },
  },
  {
    id: "respuesta-60s",
    title: "Respuesta de más de 60 s",
    async run({ rig, check, metric }) {
      const text = Array.from({ length: 16 }, (_, i) => `Este es el punto ${i + 1} de un resumen que se hace largo a propósito.`).join(" ");
      rig.respond = async (_text, turn) => rig.write(text, turn);
      const device = await ready(rig);
      await open(rig, device);
      await device.say("léeme el resumen completo");
      await finished(rig, device, 120_000);
      const total = rig.spoken.reduce((sum, s) => sum + s.ms, 0);
      check("dura más de 60 s", total > 60_000, `${Math.round(total / 1000)} s`);
      check("suena entera", Math.abs(soundingMs(device, 0) - total) < 20, `${Math.round(soundingMs(device, 0))} de ${total} ms`);
      check("sin huecos", gaps(device, 0) === 0, `${Math.round(gaps(device, 0))} ms`);
      check("en orden", device.heard().map((h) => h.text).join(" ") === text);
      const lead = maxLeadMs(device);
      metric("adelanto máximo de audio (ms)", lead);
      check("nunca adelanta más de 400 ms y un trozo", lead <= 501, `${Math.round(lead)} ms`);
      check("sigue escuchando mientras habla", !device.modes.some((m) => m.mode === "sin conexión"));
    },
  },
  {
    id: "dos-equipos",
    title: "Dos equipos a la vez",
    async run({ rig, check }) {
      rig.respond = async (text, turn) => rig.write(`Me dijiste ${text}.`, turn);
      const living = await ready(rig, "Living");
      const kitchen = await ready(rig, "Cocina");
      living.wake();
      kitchen.wake();
      await rig.wait(100);
      await living.say("uno dos tres");
      await rig.wait(400);
      await kitchen.say("cuatro cinco seis");
      await Promise.all([rig.until("terminan los dos", () => living.speaker.end > 0 && kitchen.speaker.end > 0)]);
      await rig.wait(6000);
      const heard = [living, kitchen].map((d) => d.heard().map((h) => h.text).join(" "));
      check("cada uno oye solo lo suyo", heard[0] === "Me dijiste uno dos tres." && heard[1] === "Me dijiste cuatro cinco seis.", heard.join(" | "));
      await rig.until("terminan las conversaciones", () => living.mode === "esperando" && kitchen.mode === "esperando", 20_000);
      await rig.actions.draftPost({ text: "Hola", visibility: "PUBLIC", network: "facebook" });
      await rig.wait(1000);
      await rig.until("los dos la dijeron", () => living.mode === "acción en cola" && kitchen.mode === "acción en cola", 30_000);
      await Promise.all([living.press("aprobar", 1700)]);
      await rig.wait(8000);
      check("se publica una vez", rig.published.length === 1, `${rig.published.length}`);
      check("el resultado se oye solo donde se aprobó", living.heard().some((h) => h.text.includes("se publicó")) && !kitchen.heard().some((h) => h.text.includes("se publicó")));
      check("el otro deja de ofrecerla", kitchen.mode === "esperando", kitchen.mode);
    },
  },
  {
    id: "dos-equipos-aprueban",
    title: "Dos equipos aprueban lo mismo a la vez",
    async run({ rig, check }) {
      const living = await ready(rig, "Living");
      const kitchen = await ready(rig, "Cocina");
      await rig.actions.draftPost({ text: "Una sola vez", visibility: "PUBLIC", network: "facebook" });
      await rig.wait(1000);
      await rig.until("los dos la dijeron", () => living.mode === "acción en cola" && kitchen.mode === "acción en cola", 30_000);
      await pressTogether(rig, [living, kitchen]);
      await rig.wait(10_000);
      check("se publica una sola vez", rig.published.length === 1, `${rig.published.length}`);
    },
  },
  {
    id: "red-mala",
    title: "Red lenta, con jitter y mensajes partidos",
    async run(context) {
      const { rig, check, metric } = context;
      rig.respond = async (_text, turn) => rig.write(LONG, turn);
      const device = await rig.device();
      device.setLink({ latencyMs: 80, jitterMs: 120, fragment: true });
      await rig.until("el equipo queda esperando", () => device.mode === "esperando");
      await open(rig, device);
      const voice = await device.say("qué tengo para mañana");
      await finished(rig, device);
      said(context, "se transcribe completo", "qué tengo para mañana");
      metric("fin de la voz → primer sonido con red lenta (ms)", (device.heard()[0]?.from ?? 0) - voice.to);
      metric("huecos con 80 a 200 ms de demora (ms)", gaps(device, 0));
      check("suena entera y sin huecos", gaps(device, 0) === 0 && device.heard().map((h) => h.text).join(" ") === LONG, `${Math.round(gaps(device, 0))} ms de huecos`);
    },
  },
  {
    id: "atasco-mientras-habla",
    title: "La red se atasca 1,5 s mientras la persona habla",
    async run(context) {
      const { rig, check } = context;
      const device = await ready(rig);
      await open(rig, device);
      const voice = await device.say("anota comprar pan leche y huevos");
      await rig.wait(voice.from + 300 - rig.now);
      device.cutLink();
      await rig.wait(1500);
      device.restoreLink();
      await finished(rig, device);
      said(context, "no se pierde ninguna palabra", "anota comprar pan leche y huevos");
      check("no se corta la conexión", device.connects === 1, `${device.connects} conexiones`);
    },
  },
  {
    id: "corte-de-luz",
    title: "Corte de luz del equipo con una acción en la cola",
    async run({ rig, check }) {
      const device = await ready(rig);
      await rig.wait(2000);
      await device.powerCycle();
      await rig.until("vuelve", () => device.mode === "esperando", 10_000);
      await rig.actions.draftPost({ text: "Después del corte", visibility: "PUBLIC", network: "facebook" });
      await rig.until("la dice entera", () => device.mode === "acción en cola", 30_000);
      await device.press("aprobar", 1700);
      await rig.wait(15_000);
      check("se publica una vez", rig.published.length === 1, `${rig.published.length}`);
      check("el resultado se oye en el equipo y no en la conexión vieja", device.heard().some((h) => h.text.includes("se publicó")));
    },
  },
];

async function pressTogether(rig: Rig, devices: SimDevice[]): Promise<void> {
  for (const device of devices) device.hold("aprobar", true);
  await rig.wait(1700);
  for (const device of devices) device.hold("aprobar", false);
  await rig.wait(40);
}

/** Cuánto audio llegó antes de que le tocara sonar, como mucho. */
export function maxLeadMs(device: SimDevice): number {
  let until = 0;
  let max = 0;
  for (const { ms, bytes, rate } of device.audioIn) {
    until = Math.max(until, ms) + (bytes / 2 / rate) * 1000;
    max = Math.max(max, until - ms);
  }
  return max;
}

export type ScenarioResult = {
  id: string;
  title: string;
  ok: boolean;
  checks: Check[];
  metrics: Record<string, number>;
  simulatedMs: number;
  devices: SimDevice[];
};

export async function runScenario(scenario: Scenario, options: RigOptions = {}): Promise<ScenarioResult> {
  const rig = await Rig.create(options);
  const checks: Check[] = [];
  const metrics: Record<string, number> = {};
  const check: Context["check"] = (name, ok, detail) => checks.push({ name, ok, ...(detail ? { detail } : {}) });
  const metric: Context["metric"] = (name, value) => (metrics[name] = Math.round(value));
  try {
    await scenario.run({ rig, check, metric });
  } catch (error) {
    check("el escenario termina", false, error instanceof Error ? error.message : String(error));
  }
  const simulatedMs = rig.now;
  try {
    const totals = await rig.close();
    const lost = totals.reduce((sum, t) => sum + t.micLost, 0);
    check("no se pierde audio del micrófono ni eventos en el equipo", lost === 0 && totals.every((t) => t.eventsLost === 0), `${lost} bloques`);
  } catch (error) {
    check("sin errores internos (servidor, ASan, UBSan)", false, error instanceof Error ? error.message : String(error));
  }
  return { id: scenario.id, title: scenario.title, ok: checks.every((c) => c.ok), checks, metrics, simulatedMs, devices: rig.devices };
}
