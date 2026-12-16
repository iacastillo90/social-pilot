import { describe, expect, it } from "vitest";

import { SentenceSplitter, speakable } from "../src/sentences.js";

function split(deltas: string[]): string[] {
  const s = new SentenceSplitter();
  const out = deltas.flatMap((d) => s.push(d));
  return [...out, ...s.flush()];
}

describe("SentenceSplitter", () => {
  it("emits each sentence as soon as it is complete", () => {
    const s = new SentenceSplitter();
    expect(s.push("Hola Ivan, ya revisé tus cupos")).toEqual([]);
    expect(s.push(". Te quedan tres publicaciones ")).toEqual(["Hola Ivan, ya revisé tus cupos."]);
    expect(s.push("hoy.")).toEqual([]);
    expect(s.flush()).toEqual(["Te quedan tres publicaciones hoy."]);
  });

  it("does not cut decimals, abbreviations or very short sentences", () => {
    expect(split(["Sí. Subió un 3.5 por ciento según el Dr. Pérez y la Sra. Gómez. ", "Listo."])).toEqual([
      "Sí. Subió un 3.5 por ciento según el Dr. Pérez y la Sra. Gómez.",
      "Listo.",
    ]);
  });

  it("cuts a very long run at a comma", () => {
    const long = `${"palabra ".repeat(20)}, ${"otra ".repeat(40)}`;
    const parts = split([long]);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 240)).toBe(true);
  });

  it("cuts on new lines", () => {
    expect(split(["Primero preparo el borrador\nDespués lo dejo en la cola"])).toEqual([
      "Primero preparo el borrador",
      "Después lo dejo en la cola",
    ]);
  });
});

describe("speakable", () => {
  it("removes markdown and links", () => {
    expect(speakable("**Listo**: mirá [la guía](https://x.y) o https://a.b/c\n- uno")).toBe("Listo: mirá la guía o el enlace uno");
  });
});
