import { describe, expect, it } from "vitest";

import { numberToSpanish, phonemizeSpanish, phonemizeWord } from "../src/tts/spanish-phonemes.js";

describe("phonemizeWord", () => {
  it.each([
    ["casa", "kˈasa"],
    ["perro", "pˈero"],
    ["ciudad", "sjuðˈað"],
    ["guerra", "ɡˈera"],
    ["pingüino", "pinɡwˈino"],
    ["queso", "kˈeso"],
    ["gente", "xˈente"],
    ["jamón", "xamˈon"],
    ["llave", "ʝˈaβe"],
    ["hoy", "ˈoj"],
    ["chico", "tʃˈiko"],
    ["niño", "nˈiɲo"],
    ["canción", "kansjˈon"],
    ["reloj", "relˈox"],
    ["examen", "eksˈamen"],
    ["agua", "ˈaɣwa"],
    ["enredo", "enrˈeðo"],
    ["país", "paˈis"],
    ["huevo", "wˈeβo"],
    ["teléfono", "telˈefono"],
    ["Rodríguez", "roðɾˈiɣes"],
    ["mundo", "mˈundo"],
  ])("%s → %s", (word, phonemes) => {
    expect(phonemizeWord(word)).toBe(phonemes);
  });

  it("las palabras átonas no llevan acento, las tildadas sí", () => {
    expect(phonemizeWord("de")).toBe("de");
    expect(phonemizeWord("que")).toBe("ke");
    expect(phonemizeWord("qué")).toBe("kˈe");
    expect(phonemizeWord("sol")).toBe("sˈol");
  });
});

describe("numberToSpanish", () => {
  it.each([
    [0, "cero"],
    [7, "siete"],
    [31, "treinta y uno"],
    [100, "cien"],
    [115, "ciento quince"],
    [1001, "mil uno"],
    [21000, "veintiún mil"],
    [2_021_000, "dos millones veintiún mil"],
    [1_000_000, "un millón"],
  ])("%d → %s", (n, words) => {
    expect(numberToSpanish(n)).toBe(words);
  });

  it("los muy grandes se leen cifra por cifra y los negativos fallan", () => {
    expect(numberToSpanish(1_000_000_005)).toBe("uno cero cero cero cero cero cero cero cero cinco");
    expect(() => numberToSpanish(-1)).toThrow(/no soportado/);
  });
});

describe("phonemizeSpanish", () => {
  it("separa en oraciones, lee números y deja la puntuación que el modelo entiende", () => {
    expect(phonemizeSpanish("Tengo 1.500 pesos — ¡qué bien! ¿Y vos?")).toEqual([
      "tˈenɡo mˈil kinjˈentos pˈesos, kˈe bjˈen!",
      "i bˈos?",
    ]);
  });

  it("sin letras no hay oraciones", () => {
    expect(phonemizeSpanish("")).toEqual([]);
    expect(phonemizeSpanish("... ¡¿?!")).toEqual([]);
  });
});
