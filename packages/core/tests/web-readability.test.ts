import { describe, expect, it } from "vitest";

import { htmlToText, readableHtml } from "../src/index.js";

const article = `<p>${"Mezclá la harina con el agua y la levadura, amasá diez minutos y dejá reposar una hora en un lugar tibio. ".repeat(4)}</p><p>Horneá a 200 grados durante cuarenta minutos.</p>`;

describe("lectura de páginas con Readability", () => {
  it("deja el artículo y saca menús, avisos y pies", () => {
    const html = `<html><head><title>Pan casero</title></head><body>
      <nav><a href="/">Inicio</a> | <a href="/ofertas">Ofertas del día</a> | <a href="/login">Ingresar</a></nav>
      <div class="sidebar">Suscribite al boletín y ganá un 10% de descuento</div>
      <div class="content"><h1>Pan casero</h1>${article}</div>
      <footer>© 2026 Recetas · Política de cookies</footer>
    </body></html>`;
    const { title, text } = htmlToText(html);
    expect(title).toBe("Pan casero");
    expect(text).toContain("Horneá a 200 grados");
    expect(text).not.toContain("Ofertas del día");
    expect(text).not.toContain("Política de cookies");
    // Los párrafos siguen separados.
    expect(text.split("\n").length).toBeGreaterThan(1);
  });

  it("con poco texto vuelve al corte propio y nunca rompe", () => {
    expect(readableHtml("<html><body><p>Hola</p></body></html>")).toBeUndefined();
    expect(htmlToText("<html><body><p>Horario: 9 a 18</p></body></html>").text).toBe("Horario: 9 a 18");
    expect(() => htmlToText("<<<>>><div><p>".repeat(1000))).not.toThrow();
  });

  it("no ejecuta nada de la página", () => {
    const html = `<html><body><div>${article}</div><script>globalThis.__ejecutado = true</script><img src=x onerror="globalThis.__ejecutado = true"></body></html>`;
    htmlToText(html);
    expect((globalThis as { __ejecutado?: boolean }).__ejecutado).toBeUndefined();
  });
});
