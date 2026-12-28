import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { MicTrack, readWav, resample, SpeakerTrack, tone, toBuffer, toSamples, TTS_RATE, wav } from "../device/audio.js";
import { SimClock } from "../device/clock.js";
import { frameCommands } from "../device/process.js";
import { understood } from "../device/real.js";
import { screenText, writeReport } from "../device/report.js";
import { assertSimulationAllowed, Rig } from "../device/rig.js";
import { runScenario, SCENARIOS, type ScenarioResult } from "../device/scenarios.js";

/** La CI siempre las corre; en una PC sin compilador de C se saltan y el resto de las pruebas sigue. */
const canBuild = process.env.CI !== undefined || ["make", "cc"].every((tool) => spawnSync(tool, ["--version"]).status === 0);

describe("piezas de la simulación", () => {
  it("no arranca en producción", () => {
    expect(() => assertSimulationAllowed({ NODE_ENV: "production" })).toThrow(/production/);
    expect(() => assertSimulationAllowed({ NODE_ENV: "test" })).not.toThrow();
  });

  it("el reloj corre los temporizadores en orden y respeta los cancelados", async () => {
    const clock = new SimClock(1000);
    const ran: string[] = [];
    clock.setTimeout(() => ran.push(`b ${clock.now()}`), 20);
    clock.setTimeout(() => ran.push(`a ${clock.now()}`), 10);
    clock.clearTimeout(clock.setTimeout(() => ran.push("no"), 5));
    await clock.advanceTo(15);
    expect(ran).toEqual(["a 10"]);
    await clock.advanceTo(30);
    expect(ran).toEqual(["a 10", "b 20"]);
    expect(clock.wallNow()).toBe(1030);
  });

  it("el STT falso solo reconoce las palabras cuyo audio llegó entero", () => {
    const mic = new MicTrack(1);
    const { from, to } = mic.say(100, "uno dos tres");
    const all = toBuffer(mic.read(0, 3000));
    expect(mic.recognize(all)).toBe("uno dos tres");
    const middle = ((from + to) / 2) * 32; // bytes por ms
    const lost = Buffer.concat([all.subarray(0, middle - 640), all.subarray(middle + 640)]);
    expect(mic.recognize(lost)).toBe("uno tres");
  });

  it("reconoce cada tono y los huecos en lo que suena", () => {
    const speaker = new SpeakerTrack();
    speaker.add(0, TTS_RATE, toSamples(tone(3, 200)));
    speaker.add(200, TTS_RATE, toSamples(tone(5, 200)));
    speaker.add(600, TTS_RATE, toSamples(tone(5, 100)));
    expect(speaker.heard().map((h) => [h.tone, Math.round(h.from), Math.round(h.to)])).toEqual([
      [3, 0, 200],
      [5, 200, 400],
      [5, 600, 700],
    ]);
    const { pcm, rate } = readWav(speaker.wav(1000));
    expect([rate, Math.round(pcm.length / 2 / rate)]).toEqual([TTS_RATE, 1]);
  });

  it("lee solo WAV PCM16 mono y cambia la frecuencia", () => {
    const samples = Int16Array.from({ length: 480 }, (_, i) => i);
    const { pcm, rate } = readWav(wav(toBuffer(samples), 48_000));
    expect(resample(toSamples(pcm), rate, 16_000)).toHaveLength(160);
    const stereo = wav(toBuffer(samples), 48_000);
    stereo.writeUInt16LE(2, 22);
    expect(() => readWav(stereo)).toThrow(/mono/);
    expect(() => readWav(Buffer.from("hola"))).toThrow(/WAV/);
  });

  it("parte un mensaje en marcos y pedazos como el cliente del ESP32", () => {
    const orders = frameCommands(Buffer.alloc(5000, 1), true, [100]).map((c) => c.split(" ").slice(0, 5).join(" "));
    expect(orders).toEqual(["F 2 0 100 0", "F 0 1 4900 0", "F 0 1 4900 4096"]);
  });

  it("mide qué parte de lo dicho se entendió y dibuja la pantalla", () => {
    expect(understood("¿Qué tengo mañana?", "que tengo manana")).toBe(1);
    expect(understood("uno dos", "uno")).toBe(0.5);
    const screen = Buffer.alloc(1024);
    screen[0] = 0b0111;
    expect(screenText(screen).split("\n").slice(0, 2)).toEqual(["█", "▀"]);
  });
});

describe.skipIf(!canBuild)("equipo simulado", () => {
  const scenario = (id: string) => SCENARIOS.find((s) => s.id === id) ?? expect.fail(`falta ${id}`);

  /** Lo que se compara entre corridas: sin los identificadores al azar. */
  const trace = (result: ScenarioResult): unknown => ({
    checks: result.checks,
    metrics: result.metrics,
    devices: result.devices.map((d) => ({
      heard: d.heard(),
      timeline: JSON.stringify(d.timeline).replace(/[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{64}|(rem|dev|ntf)_[0-9a-f]+/g, "ID"),
    })),
  });

  it("un turno sale bien y dos corridas dan exactamente lo mismo", { timeout: 60_000 }, async () => {
    const first = await runScenario(scenario("turno-normal"));
    expect(first.checks.filter((c) => !c.ok)).toEqual([]);
    expect(trace(await runScenario(scenario("turno-normal")))).toEqual(trace(first));
    // Otra semilla cambia el ruido y nada más.
    expect((await runScenario(scenario("turno-normal"), { seed: 7 })).ok).toBe(true);
  });

  it("un escenario que falla lo dice y el informe lo muestra", { timeout: 60_000 }, async () => {
    const result = await runScenario({
      id: "falla",
      title: "Falla a propósito",
      run: async ({ rig, check }) => {
        await rig.device();
        check("esto no", false, "a | b");
        await rig.until("algo imposible", () => false, 50);
      },
    });
    expect(result.ok).toBe(false);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sim-informe-"));
    try {
      const report = await fs.readFile(await writeReport(dir, [result]), "utf8");
      expect(report).toContain("**0 de 1 escenarios bien.**");
      expect(report).toContain("esto no (a \\| b)");
      expect(report).toContain("Nunca pasó: algo imposible (50 ms)");
      expect(await fs.readdir(path.join(dir, "falla", "living"))).toEqual(["linea-de-tiempo.json", "microfono.wav", "pantalla.txt", "parlante.wav"]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("si el equipo simulado se cae, el escenario falla en lugar de colgarse", { timeout: 60_000 }, async () => {
    const rig = await Rig.create();
    const device = await rig.device();
    device.kill();
    await expect(rig.wait(100)).rejects.toThrow(/equipo simulado terminó/);
    await expect(rig.close()).rejects.toThrow();
  });
});
