import { describe, expect, it } from "vitest";

import { DEFAULT_FILLER_DELAY_MS, FILLER_PHRASES, FillerPhrases, WorkingFiller, workingFillerFromEnv } from "../src/filler.js";
import { matchQuickIntent, normalizePhrase, quickIntentsFromEnv, sayDate, sayTime, sayVolume, VOLUME_STEP } from "../src/quick-intents.js";
import { FakeClock } from "./clock.js";

describe("matchQuickIntent: solo frases claras", () => {
  it.each([
    ["¿Qué hora es?", { kind: "time" }],
    ["Oye, ¿qué horas son?", { kind: "time" }],
    ["dime la hora por favor", { kind: "time" }],
    ["¿Qué día es hoy?", { kind: "date" }],
    ["¿A qué fecha estamos?", { kind: "date" }],
    ["Sube el volumen.", { kind: "volume_step", delta: VOLUME_STEP }],
    ["súbele un poco el volumen", { kind: "volume_step", delta: VOLUME_STEP }],
    ["Bajá el volumen", { kind: "volume_step", delta: -VOLUME_STEP }],
    ["menos volumen", { kind: "volume_step", delta: -VOLUME_STEP }],
    ["Volumen al 50.", { kind: "volume_set", level: 50 }],
    ["pon el volumen al 30%", { kind: "volume_set", level: 30 }],
    ["volumen a cincuenta", { kind: "volume_set", level: 50 }],
    ["volumen al setenta y cinco por ciento", { kind: "volume_set", level: 75 }],
    ["volumen al máximo", { kind: "volume_set", level: 100 }],
    ["Silencio.", { kind: "volume_set", level: 0 }],
    ["Para.", { kind: "stop" }],
    ["¡Cállate!", { kind: "stop" }],
    ["cancela", { kind: "stop" }],
    ["ya para por favor", { kind: "stop" }],
  ])("%s", (text, intent) => {
    expect(matchQuickIntent(text)).toEqual(intent);
  });

  it.each([
    "para qué sirve el volumen",
    "¿qué hora es en Tokio?",
    "qué día es el cumpleaños de mi mamá",
    "sube la foto a LinkedIn",
    "volumen al 150",
    "volumen al gusto",
    "cancela la reunión de mañana",
    "publica en LinkedIn que hoy es viernes",
    "recuérdame en 10 minutos sacar la ropa",
    "",
    "   ",
    "sube el volumen ".repeat(10),
  ])("pasa al modelo: %j", (text) => {
    expect(matchQuickIntent(text)).toBeUndefined();
  });

  it("normaliza tildes, signos y espacios", () => {
    expect(normalizePhrase("  ¿Qué   HORA es?! ")).toBe("que hora es");
  });
});

describe("respuestas del atajo", () => {
  // 26/12/2026 18:04 UTC = 15:04 en Santiago (verano, UTC-3).
  const at = new Date("2026-12-26T18:04:00Z");

  it("dice la hora y la fecha en la zona de la persona", () => {
    expect(sayTime(at, "America/Santiago")).toBe("Son las 15:04.");
    expect(sayTime(new Date("2026-12-26T04:07:00Z"), "America/Santiago")).toBe("Es la 1:07.");
    expect(sayTime(at, "UTC")).toBe("Son las 18:04.");
    expect(sayDate(at, "America/Santiago")).toBe("Hoy es sábado 26 de diciembre de 2026.");
    expect(sayDate(new Date("2026-12-27T02:00:00Z"), "America/Santiago")).toBe("Hoy es sábado 26 de diciembre de 2026.");
  });

  it("dice el volumen", () => {
    expect([sayVolume(0), sayVolume(40), sayVolume(100)]).toEqual(["Listo, en silencio.", "Volumen al 40.", "Volumen al máximo."]);
  });

  it("se apaga con VOICE_QUICK_INTENTS=off y rechaza una zona inválida", () => {
    expect(quickIntentsFromEnv({}, undefined)).toEqual({ timeZone: "America/Santiago" });
    expect(quickIntentsFromEnv({}, "Europe/Madrid")).toEqual({ timeZone: "Europe/Madrid" });
    expect(quickIntentsFromEnv({ VOICE_QUICK_INTENTS: "off" }, "UTC")).toBeUndefined();
    expect(() => quickIntentsFromEnv({}, "Marte/Olimpo")).toThrow(/Zona horaria/);
  });
});

describe("frase de espera", () => {
  it("se turnan las frases", () => {
    const phrases = new FillerPhrases();
    expect([phrases.pick(), phrases.pick()]).toEqual([FILLER_PHRASES[0], FILLER_PHRASES[1]]);
    expect(() => new FillerPhrases([])).toThrow();
  });

  it("suena una vez, a los ~700 ms, solo si nada habló todavía", async () => {
    const clock = new FakeClock();
    let started = false;
    const said: number[] = [];
    const filler = new WorkingFiller({ clock, delayMs: 700, started: () => started, say: () => said.push(clock.now()) });
    filler.toolStarted();
    filler.toolStarted();
    await clock.advance(699);
    expect(said).toEqual([]);
    await clock.advance(1);
    expect(said).toEqual([700]);
    filler.toolStarted();
    await clock.advance(5000);
    expect(said).toEqual([700]);

    const late = new WorkingFiller({ clock, delayMs: 700, started: () => started, say: () => said.push(-1) });
    late.toolStarted();
    started = true; // empezó la respuesta antes de que venciera
    await clock.advance(1000);
    const cancelled = new WorkingFiller({ clock, delayMs: 700, started: () => false, say: () => said.push(-2) });
    cancelled.toolStarted();
    cancelled.cancel();
    await clock.advance(1000);
    expect(said).toEqual([700]);
    expect(clock.pending).toBe(0);
  });

  it("se apaga con VOICE_FILLER=off y valida la espera", () => {
    expect(workingFillerFromEnv({})).toEqual({ delayMs: DEFAULT_FILLER_DELAY_MS });
    expect(workingFillerFromEnv({ VOICE_FILLER: "off" })).toBeUndefined();
    expect(workingFillerFromEnv({ VOICE_FILLER_MS: "900" })).toEqual({ delayMs: 900 });
    expect(() => workingFillerFromEnv({ VOICE_FILLER_MS: "rápido" })).toThrow(/VOICE_FILLER_MS/);
  });
});
