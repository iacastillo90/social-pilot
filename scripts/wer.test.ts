import { describe, expect, it } from "vitest";

import { normalizeWords, percentile, wordErrors } from "./wer.js";

describe("tasa de error por palabra", () => {
  it("ignora mayúsculas, tildes y puntuación, pero no la ñ", () => {
    expect(normalizeWords("¿Mañana, a las 9:30? ¡Sí! Pingüino.")).toEqual(["mañana", "a", "las", "9", "30", "si", "pinguino"]);
    expect(wordErrors("el año", "el ano")).toEqual({ errors: 1, words: 2 });
  });

  it("cuenta palabras cambiadas, perdidas y agregadas", () => {
    expect(wordErrors("manda el correo a Ana", "Manda el correo a Ana.")).toEqual({ errors: 0, words: 5 });
    expect(wordErrors("manda el correo a Ana", "manda un correo Ana")).toEqual({ errors: 2, words: 5 });
    expect(wordErrors("hola", "hola qué tal")).toEqual({ errors: 2, words: 1 });
    expect(wordErrors("uno dos tres", "")).toEqual({ errors: 3, words: 3 });
    expect(wordErrors("", "ruido")).toEqual({ errors: 1, words: 0 });
  });

  it("saca percentiles por rango más cercano", () => {
    const values = Array.from({ length: 20 }, (_, i) => 20 - i);
    expect(percentile(values, 50)).toBe(10);
    expect(percentile(values, 95)).toBe(19);
    expect(percentile([7], 95)).toBe(7);
  });
});
