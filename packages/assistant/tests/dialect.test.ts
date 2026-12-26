import { describe, expect, it } from "vitest";

import { buildSystemPrompt, dialectFromEnv } from "../src/index.js";

const base = { now: new Date("2026-12-26T12:00:00Z"), timeZone: "America/Santiago", channel: "chat" as const };

describe("cómo habla el asistente", () => {
  it("por defecto en español neutro, con tuteo", () => {
    const prompt = buildSystemPrompt(base);
    expect(prompt).toContain("español neutro");
    expect(prompt).not.toContain("rioplatense");
  });

  it("rioplatense si se pide", () => {
    expect(buildSystemPrompt({ ...base, dialect: "rioplatense" })).toContain("español rioplatense");
  });

  it("lee ASSISTANT_DIALECT y cae en neutro con cualquier otra cosa", () => {
    expect(dialectFromEnv({})).toBe("neutro");
    expect(dialectFromEnv({ ASSISTANT_DIALECT: " Rioplatense " })).toBe("rioplatense");
    expect(dialectFromEnv({ ASSISTANT_DIALECT: "klingon" })).toBe("neutro");
  });
});
