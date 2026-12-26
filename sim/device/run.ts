/**
 * `corepack pnpm sim:device`: corre los escenarios del ESP32 simulado y deja en
 * `sim/out/device/` un WAV con lo que sonaría, la línea de tiempo en JSON y un
 * informe (report.json y report.md). Sale con error si falla un chequeo.
 *
 * Opciones: `--only <nombre>` (se puede repetir) y `--out <carpeta>`.
 * Todo es simulado: servidor de voz real con transcripción, modelo y voz falsos.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { SimDevice, type SimDeviceOptions } from "./device.js";
import { Harness } from "./harness.js";
import { SileroModel } from "../../packages/voice-server/src/index.js";
import { Netem } from "./netem.js";
import { SCENARIOS, type Check, type ScenarioContext } from "./scenarios.js";
import { OUTPUT_RATE } from "./speaker.js";
import { writeWav } from "./wav.js";

export type ScenarioResult = { name: string; title: string; ok: boolean; ms: number; checks: Check[]; metrics: Record<string, number>; error?: string };

const SCENARIO_TIMEOUT_MS = 120_000;

export async function runScenarios(options: { only?: string[]; outDir?: string; basePort?: number } = {}): Promise<ScenarioResult[]> {
  const selected = SCENARIOS.filter((s) => !options.only?.length || options.only.includes(s.name));
  const results: ScenarioResult[] = [];
  let port = options.basePort ?? 18900;
  for (const scenario of selected) {
    const harness = new Harness(port++);
    harness.addDevice("token-esp32-01", "esp32-01");
    await harness.start();
    const net = new Netem(harness.port);
    const netPort = await net.start();
    const devices: SimDevice[] = [];
    const checks: Check[] = [];
    const metrics: Record<string, number> = {};
    const ctx: ScenarioContext & { device: (o?: Partial<SimDeviceOptions>, waitAuth?: boolean) => Promise<SimDevice> } = {
      harness,
      net,
      async device(overrides = {}, waitAuth = true) {
        const d = new SimDevice({ url: `ws://127.0.0.1:${netPort}`, token: "token-esp32-01", deviceId: "esp32-01", reconnectMs: 300, ...overrides });
        devices.push(d);
        d.start();
        if (waitAuth) await d.waitFor("auth_ok", 5000, 0);
        return d;
      },
      check: (name, ok, detail) => checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) }),
      metric: (name, value) => {
        metrics[name] = Math.round(value);
      },
      restartServer: () => harness.start(),
      async useSilero() {
        await harness.stop();
        harness.silero = SileroModel.load();
        await harness.start();
      },
    };
    const started = performance.now();
    let error: string | undefined;
    try {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        scenario.run(ctx),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`pasó de ${SCENARIO_TIMEOUT_MS / 1000} s`)), SCENARIO_TIMEOUT_MS);
        }),
      ]).finally(() => clearTimeout(timer));
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    const ms = Math.round(performance.now() - started);
    if (options.outDir) {
      mkdirSync(options.outDir, { recursive: true });
      devices.forEach((d, i) => {
        const suffix = devices.length > 1 ? `-${i + 1}` : "";
        writeWav(path.join(options.outDir!, `${scenario.name}${suffix}.wav`), { samples: d.speaker.render(d.now()), sampleRate: OUTPUT_RATE });
        writeFileSync(path.join(options.outDir!, `${scenario.name}${suffix}.timeline.json`), `${JSON.stringify(d.timeline, null, 1)}\n`);
      });
    } else devices.forEach((d) => d.speaker.render(d.now()));
    const speaker = devices[0]?.speaker.stats;
    if (speaker) {
      metrics["ms que sonaron"] = speaker.playedMs;
      metrics["ms cortados por audio_stop"] = Math.round(speaker.cutMs);
      metrics["ms descartados por cola llena"] = Math.round(speaker.droppedMs);
    }
    await Promise.all(devices.map((d) => d.stop()));
    await net.stop();
    await harness.stop();
    const ok = !error && checks.length > 0 && checks.every((c) => c.ok);
    results.push({ name: scenario.name, title: scenario.title, ok, ms, checks, metrics, ...(error ? { error } : {}) });
    console.log(`${ok ? "✓" : "✗"} ${scenario.title} (${(ms / 1000).toFixed(1)} s)${error ? `: ${error}` : ""}`);
    for (const c of checks) if (!c.ok) console.log(`    ✗ ${c.name}${c.detail ? `: ${c.detail}` : ""}`);
  }
  return results;
}

export function renderReport(results: ScenarioResult[]): string {
  const passed = results.filter((r) => r.ok).length;
  const lines = [
    "# ESP32 simulado: informe",
    "",
    `**${passed} de ${results.length} escenarios en verde.** Todo es simulado: servidor de voz real, con transcripción,`,
    "modelo y voz falsos, y la voz de la persona es un tono. No prueba eco, Wi-Fi, micrófono ni parlante reales",
    "(ver `docs/PRUEBA_HARDWARE.md`).",
    "",
    "| Escenario | Resultado | Duración | Métricas |",
    "|---|---|---|---|",
  ];
  for (const r of results) {
    const m = Object.entries(r.metrics)
      .map(([k, v]) => `${k}: ${v}`)
      .join("; ");
    lines.push(`| ${r.title} | ${r.ok ? "en verde" : "falla"} | ${(r.ms / 1000).toFixed(1)} s | ${m} |`);
  }
  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    lines.push("", "## Fallas", "");
    for (const r of failed) {
      if (r.error) lines.push(`- **${r.title}:** ${r.error}`);
      for (const c of r.checks.filter((c) => !c.ok)) lines.push(`- **${r.title}:** ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--real")) {
    console.error("--real (Whisper y Piper locales) todavía no está: ver docs/PLAN_ASISTENTE.md, fase 3.");
    process.exit(2);
  }
  const only: string[] = [];
  let outDir = path.resolve("sim/out/device");
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--only" && args[i + 1]) only.push(args[++i]!);
    else if (args[i] === "--out" && args[i + 1]) outDir = path.resolve(args[++i]!);
  }
  const results = await runScenarios({ only, outDir });
  writeFileSync(path.join(outDir, "report.json"), `${JSON.stringify({ simulated: true, results }, null, 2)}\n`);
  writeFileSync(path.join(outDir, "report.md"), renderReport(results));
  console.log(`\nInforme: ${path.relative(process.cwd(), path.join(outDir, "report.md"))}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
