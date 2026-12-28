/**
 * Equipo simulado contra el servidor de voz:
 *   corepack pnpm sim:device [--only id,id] [--out carpeta] [--list]
 *   corepack pnpm sim:device --real [--wav grabacion.wav]
 * Con `--real` usa Whisper y Piper de esta máquina y tarda lo que dura la conversación. Sin él,
 * el reloj es simulado y el resultado sale siempre igual.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import { MIC_RATE, readWav, resample, toSamples } from "./audio.js";
import { loadRealEngines, REAL_SCENARIOS, recordingScenario } from "./real.js";
import { writeReport } from "./report.js";
import { assertSimulationAllowed } from "./rig.js";
import { runScenario, SCENARIOS, type Scenario, type ScenarioResult } from "./scenarios.js";

async function main(): Promise<void> {
  assertSimulationAllowed();
  const { values } = parseArgs({
    options: {
      only: { type: "string" },
      real: { type: "boolean", default: false },
      wav: { type: "string" },
      list: { type: "boolean", default: false },
      out: { type: "string", default: fileURLToPath(new URL("../out/device", import.meta.url)) },
    },
  });
  if (values.wav && !values.real) throw new Error("--wav necesita --real: el STT falso no entiende grabaciones.");
  const all = values.wav ? [recording(values.wav)] : values.real ? REAL_SCENARIOS : SCENARIOS;
  if (values.list) {
    for (const s of all) console.log(`${s.id.padEnd(26)} ${s.title}`);
    return;
  }
  const wanted = values.only?.split(",").map((id) => id.trim());
  const unknown = wanted?.filter((id) => !all.some((s) => s.id === id)) ?? [];
  if (unknown.length > 0) throw new Error(`No conozco: ${unknown.join(", ")}. Usa --list.`);
  const real = values.real ? await loadRealEngines() : undefined;
  const results: ScenarioResult[] = [];
  try {
    for (const scenario of all.filter((s) => !wanted || wanted.includes(s.id))) {
      const result = await runScenario(scenario, { real });
      results.push(result);
      console.log(`${result.ok ? "✓" : "✗"} ${result.title} (${(result.simulatedMs / 1000).toFixed(1)} s ${real ? "reales" : "simulados"})`);
      for (const c of result.checks) if (!c.ok) console.log(`    ✗ ${c.name}${c.detail ? `: ${c.detail}` : ""}`);
      if (real) for (const [name, value] of Object.entries(result.metrics)) console.log(`    ${name}: ${value}`);
    }
  } finally {
    await real?.close();
  }
  const file = await writeReport(values.out, results, values.real);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} de ${results.length} escenarios bien. Informe: ${file}`);
  if (failed > 0) process.exitCode = 1;
}

function recording(file: string): Scenario {
  const { pcm, rate } = readWav(readFileSync(file));
  return recordingScenario(path.basename(file), resample(toSamples(pcm), rate, MIC_RATE));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
