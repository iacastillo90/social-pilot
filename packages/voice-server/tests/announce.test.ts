import { describe, expect, it } from "vitest";

import { spokenNotice } from "../src/announce.js";

describe("spokenNotice", () => {
  it("lee un recordatorio con su título", () => {
    expect(spokenNotice({ kind: "reminder", title: "Llamar al dentista" })).toBe("Recordatorio: Llamar al dentista");
  });

  it("de un aviso del sistema dice solo la primera frase y remite al panel", () => {
    expect(
      spokenNotice({
        kind: "system",
        title: "La conexión con Instagram vence mañana. Genera un token nuevo de Instagram, pégalo en Ajustes > Conexiones y actualiza la fecha.",
      }),
    ).toBe("La conexión con Instagram vence mañana. Te dejé los pasos en el panel.");
  });

  it("un aviso corto del sistema se dice entero", () => {
    expect(spokenNotice({ kind: "system", title: "En 15 minutos: Reunión con Ana" })).toBe("En 15 minutos: Reunión con Ana");
  });

  it("del resultado de una rutina dice la primera línea y remite al panel", () => {
    expect(spokenNotice({ kind: "routine", title: "Resumen de la mañana: Lo urgente es pagar la luz." })).toBe(
      "Resumen de la mañana: Lo urgente es pagar la luz. El resultado completo está en el panel.",
    );
    expect(spokenNotice({ kind: "routine", title: "Informe: tres opciones…" })).toBe("Informe: tres opciones. El resultado completo está en el panel.");
  });
});
