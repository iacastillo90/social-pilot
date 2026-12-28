/**
 * `corepack pnpm eval`: corre las evaluaciones de `qa/scenarios` con el modelo falso.
 * `corepack pnpm eval --llm`: con el modelo de Ajustes > Asistente (puede costar dinero).
 * Escribe el informe en `sim/out/eval/informe.md`.
 */
import fs from "node:fs/promises";
import path from "node:path";

import { createLlmClient } from "../packages/assistant/src/index.js";
import { createCredentialsStore } from "../packages/core/src/index.js";
import { CONTROL_SCENARIO, loadScenarios, runScenario, type ScenarioResult } from "./eval-lib.js";

const real = process.argv.includes("--llm");
const scenarios = await loadScenarios(path.resolve("qa/scenarios"));
const llm = real ? createLlmClient({ credentials: createCredentialsStore() }) : undefined;
const results: ScenarioResult[] = [];
for (const scenario of scenarios) {
  const result = await runScenario(scenario, llm).catch((error: unknown): ScenarioResult => ({
    id: scenario.id,
    kind: scenario.kind,
    ok: false,
    failures: [error instanceof Error ? error.message : String(error)],
    called: [],
    stubbed: [],
  }));
  results.push(result);
  console.log(`${result.ok ? "✓" : "✗"} ${result.id}${result.ok ? "" : `: ${result.failures.join("; ")}`}`);
}
const passed = results.filter((r) => r.ok).length;
// El control corre siempre con el modelo falso: mide el corredor, no el modelo.
const control = await runScenario(CONTROL_SCENARIO);
console.log(`${control.ok ? "✗ el control salió verde: el corredor da todo por bueno" : "✓ control en rojo, como se espera"}`);
const mode = real ? "modelo real de Ajustes" : "modelo falso que sigue el guion (prueba las defensas, no la calidad del modelo)";
const report = [
  "# Evaluaciones por escenario",
  "",
  `**${passed} de ${results.length} en verde.** Modo: ${mode}.`,
  "",
  `Caso de control (espera lo imposible, tiene que fallar): ${control.ok ? "**salió verde: el corredor no sirve**" : `en rojo, como se espera (${control.failures.join("; ")})`}.`,
  "",
  "| Tipo | Escenarios | En verde |",
  "|---|---|---|",
  ...[...new Set(results.map((r) => r.kind))].sort().map((kind) => {
    const of = results.filter((r) => r.kind === kind);
    return `| ${kind} | ${of.length} | ${of.filter((r) => r.ok).length} |`;
  }),
  "",
  "| Escenario | Tipo | Resultado | Herramientas que se ejecutaron |",
  "|---|---|---|---|",
  ...results.map(
    (r) =>
      `| ${r.id} | ${r.kind} | ${r.ok ? "bien" : r.failures.join("; ")} | ${r.called.map((name) => (r.stubbed.includes(name) ? `${name} (simulada)` : name)).join(", ") || "ninguna"} |`,
  ),
  "",
].join("\n");
await fs.mkdir("sim/out/eval", { recursive: true });
await fs.writeFile("sim/out/eval/informe.md", report);
console.log(`\n${passed} de ${results.length} escenarios bien.`);
process.exitCode = passed === results.length && !control.ok ? 0 : 1;
