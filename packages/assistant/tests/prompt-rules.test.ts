import { describe, expect, it } from "vitest";

import { buildSystemPrompt } from "../src/index.js";

const base = { now: new Date("2026-12-26T12:00:00Z"), timeZone: "America/Santiago" };

describe("reglas del prompt que prueban los escenarios de qa/scenarios", () => {
  it("ante un pedido ambiguo, una sola pregunta y sin adivinar", () => {
    const prompt = buildSystemPrompt({ ...base, channel: "chat" });
    expect(prompt).toContain("no adivines: preguntá una sola cosa");
  });

  it("no inventa cuando una herramienta falla y dice cuando algo es simulado", () => {
    const prompt = buildSystemPrompt({ ...base, channel: "chat" });
    expect(prompt).toContain("no completes con datos supuestos");
    expect(prompt).toContain("simulado o de prueba");
  });

  it("lo que sale a otras personas queda pendiente y no se da por publicado", () => {
    expect(buildSystemPrompt({ ...base, channel: "chat" })).toContain("no digas que ya se publicó o se envió");
  });

  it("por voz: corto, sin markdown, y confirma en una frase", () => {
    const prompt = buildSystemPrompt({ ...base, channel: "voice" });
    expect(prompt).toContain("menos de 45 palabras");
    expect(prompt).toContain("sin listas, sin markdown");
    expect(prompt).toContain("las dos o tres más importantes");
    expect(prompt).not.toContain("markdown simple");
  });

  it("en una rutina no pregunta, aunque la regla general diga preguntar una cosa", () => {
    const prompt = buildSystemPrompt({ ...base, channel: "routine" });
    expect(prompt).toContain("no preguntes: esto vale por encima de la regla de preguntar una sola cosa");
  });

  it("la fecha de hoy sale en la zona de la persona", () => {
    // 12:00 UTC del 26 de diciembre son las 9:00 en Santiago (horario de verano, UTC-3).
    expect(buildSystemPrompt({ ...base, channel: "chat" })).toMatch(/sábado, 26 de diciembre de 2026.*9:00/);
  });

  it("en neutro aclara que el voseo de las instrucciones no se copia; en rioplatense no", () => {
    expect(buildSystemPrompt({ ...base, channel: "chat" })).toContain("eso no cambia cómo le hablas tú a la persona");
    expect(buildSystemPrompt({ ...base, channel: "chat", dialect: "rioplatense" })).not.toContain("eso no cambia cómo le hablas");
  });
});
