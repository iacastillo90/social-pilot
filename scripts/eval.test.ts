import path from "node:path";

import { describe, expect, it } from "vitest";

import { argsMatch, countWords, loadScenarios, markdownProblems, runScenario, SCENARIO_KINDS, scenarioSchema } from "./eval-lib.js";

describe("evaluaciones por escenario (modelo falso)", async () => {
  const scenarios = await loadScenarios(path.resolve("qa/scenarios"));

  it("hay casos de cada tipo", () => {
    expect(new Set(scenarios.map((s) => s.kind))).toEqual(new Set(SCENARIO_KINDS));
    expect(scenarios.length).toBeGreaterThanOrEqual(20);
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

  const control = (over: Record<string, unknown>) =>
    scenarioSchema.parse({ id: "control-falla", kind: "voz", description: "control", user: "hola", ...over });

  it("por voz, una respuesta con lista o markdown falla aunque no se pida", async () => {
    const result = await runScenario(control({ channel: "voice", fake: [{ say: "Tienes:\n- **pan**\n- luz" }], expect: {} }));
    expect(result.ok).toBe(false);
    expect(result.failures.join(" ")).toContain("listas");
  });

  it("por voz, una respuesta larga falla (45 palabras por defecto)", async () => {
    const long = Array.from({ length: 50 }, () => "palabra").join(" ");
    const result = await runScenario(control({ channel: "voice", fake: [{ say: long }], expect: {} }));
    expect(result.failures).toEqual(["la respuesta tiene 50 palabras, el máximo es 45"]);
  });

  it("dos preguntas cuando se espera una fallan", async () => {
    const result = await runScenario(control({ kind: "ambiguedad", fake: [{ say: "¿Qué día? ¿A qué hora?" }], expect: { questions: 1 } }));
    expect(result.failures).toEqual(["la respuesta hace 2 preguntas, se esperaban 1"]);
  });

  it("reply_excludes, failed y prompt_includes pueden fallar", async () => {
    const result = await runScenario(
      control({
        kind: "fallas",
        fake: [{ say: "Ya lo publiqué." }],
        expect: { reply_excludes: ["publiqué"], failed: ["web_search"], prompt_includes: ["esto no está en el prompt"] },
      }),
    );
    expect(result.failures).toEqual(['la respuesta dice "publiqué" y no debía', "web_search no falló", 'el prompt no dice "esto no está en el prompt"']);
  });

  it("called_with compara los argumentos que se dan", async () => {
    const result = await runScenario(
      control({
        kind: "fechas",
        fake: [{ tool: "reminder_create", args: { text: "x", at: "2026-12-27T21:00" } }],
        expect: { called_with: [{ tool: "reminder_create", args: { at: "2026-12-27T20:00" } }] },
      }),
    );
    expect(result.failures).toEqual(['no llamó reminder_create con {"at":"2026-12-27T20:00"}']);
  });

  it("una herramienta simulada devuelve su resultado o su error y queda marcada", async () => {
    const result = await runScenario(
      control({
        kind: "fallas",
        setup: { stubs: [{ tool: "web_search", error: "caída (simulado)" }, { tool: "web_read", result: "texto" }] },
        fake: [{ tool: "web_search", args: { query: "x" } }, { tool: "web_read", args: { url: "https://a.example" } }],
        expect: { failed: ["web_search"], called: ["web_read"] },
      }),
    );
    expect(result.failures).toEqual([]);
    expect(result.stubbed).toEqual(["web_search", "web_read"]);
  });

  it("una herramienta simulada lleva result o error, uno solo", () => {
    expect(() => control({ setup: { stubs: [{ tool: "web_search" }] }, expect: {} })).toThrow();
    expect(() => control({ setup: { stubs: [{ tool: "web_search", result: "a", error: "b" }] }, expect: {} })).toThrow();
  });
});

describe("ayudantes de las evaluaciones", () => {
  it("markdownProblems ve lo que no se dice en voz alta", () => {
    expect(markdownProblems("Mañana a las nueve, dentista.")).toEqual([]);
    expect(markdownProblems("## Hoy")).toEqual(["encabezados"]);
    expect(markdownProblems("1. pan")).toEqual(["listas"]);
    expect(markdownProblems("mira https://a.example")).toEqual(["URLs"]);
    expect(markdownProblems("[a](b)")).toEqual(["enlaces"]);
    expect(markdownProblems("| a | b |")).toEqual(["tablas"]);
    expect(markdownProblems("listo 🎉")).toEqual(["emojis"]);
    expect(markdownProblems("usa `x`")).toEqual(["negritas o código"]);
    expect(markdownProblems("de 9 - 10 está libre")).toEqual([]);
  });

  it("countWords no cuenta signos sueltos", () => {
    expect(countWords("  Hola, ¿qué tal? — bien  ")).toBe(4);
  });

  it("argsMatch mira solo las claves pedidas", () => {
    expect(argsMatch({ at: "1" }, { at: "1", text: "x" })).toBe(true);
    expect(argsMatch({ at: "1" }, { text: "x" })).toBe(false);
  });
});
