import { describe, expect, it } from "vitest";

import { createAnnouncer, offlineNotice, spokenNotice } from "../src/announce.js";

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

describe("offlineNotice", () => {
  it("dice qué sonó mientras el equipo no tenía conexión", () => {
    expect(offlineNotice([])).toBeNull();
    expect(offlineNotice(["Tomar agua."])).toBe("Mientras no tenía conexión sonó un recordatorio: Tomar agua.");
    expect(offlineNotice(["Tomar agua", "Sacar la basura"])).toBe(
      "Mientras no tenía conexión sonaron 2 recordatorios: Tomar agua y Sacar la basura.",
    );
    expect(offlineNotice(["a", "b", "c", "d", "e", "f", "g"])).toBe(
      "Mientras no tenía conexión sonaron 7 recordatorios: a; b; c; d; e y 2 más.",
    );
  });
});

describe("createAnnouncer", () => {
  it("un aviso que falla con el equipo libre no traba a los demás ni se pierde", async () => {
    const said: string[] = [];
    let claimed = false;
    let broken = true;
    const run = createAnnouncer({
      canAnnounce: () => true,
      claim: async () => (claimed ? [] : ((claimed = true), ["a", "b"].map((id) => ({ id, kind: "reminder", title: id })))),
      announce: async (id) => {
        if (id === "a" && broken) return 0;
        said.push(id);
        return 1;
      },
    });
    await run();
    await run();
    expect(said).toEqual(["b"]);
    broken = false;
    await run();
    expect(said).toEqual(["b", "a"]);
  });

  it("guarda los avisos que no pudo decir y no empieza dos rondas a la vez", async () => {
    const said: string[] = [];
    let claims = 0;
    let free = true;
    const run = createAnnouncer({
      canAnnounce: () => free,
      claim: async () => (++claims === 1 ? ["a", "b", "c"].map((id) => ({ id, kind: "reminder", title: id })) : []),
      announce: async (id) => {
        if (!free) return 0;
        said.push(id);
        free = false; // La persona empieza a hablar mientras suena.
        return 1;
      },
    });

    await Promise.all([run(), run()]);
    expect(said).toEqual(["a"]);
    await run();
    expect(claims).toBe(1);
    free = true;
    await run();
    free = true;
    await run();
    expect(said).toEqual(["a", "b", "c"]);
  });

  it("le pasa al equipo qué recordatorio es, y nada si es otra clase de aviso", async () => {
    const said: unknown[] = [];
    const notices = [
      { id: "a", kind: "reminder", title: "Tomar agua", refId: "rem_1" },
      { id: "b", kind: "system", title: "Vence un token", refId: "token" },
    ];
    await createAnnouncer({
      canAnnounce: () => true,
      claim: async () => notices.splice(0),
      announce: async (...args) => said.push(args),
    })();
    expect(said).toEqual([["a", "Recordatorio: Tomar agua", "rem_1"], ["b", "Vence un token", undefined]]);
  });
});
