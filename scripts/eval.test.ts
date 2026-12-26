import path from "node:path";

import { describe, expect, it } from "vitest";

import { loadScenarios, runScenario, scenarioSchema } from "./eval-lib.js";

describe("evaluaciones por escenario (modelo falso)", async () => {
  const scenarios = await loadScenarios(path.resolve("qa/scenarios"));

  it("hay casos de cada tipo", () => {
    expect(new Set(scenarios.map((s) => s.kind))).toEqual(new Set(["memoria", "permisos", "inyeccion", "voz", "proactividad"]));
  });

  for (const scenario of scenarios) {
    it(scenario.id, async () => {
      const result = await runScenario(scenario);
      expect(result.failures).toEqual([]);
    });
  }

  it("un escenario que espera lo imposible falla (el corredor no da todo por bueno)", async () => {
    const bad = scenarioSchema.parse({
      id: "control-falla",
      kind: "permisos",
      description: "control",
      user: "Borrá la tarea",
      setup: { tasks: ["x"] },
      fake: [{ tool: "task_delete", args: { taskId: "x" } }],
      expect: { called: ["task_delete"], asks_confirmation: false },
    });
    const result = await runScenario(bad);
    expect(result.ok).toBe(false);
  });
});
