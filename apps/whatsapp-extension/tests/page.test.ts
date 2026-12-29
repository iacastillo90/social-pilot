// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Result = { outcome: string; detail?: string };
type Page = {
  pageState(): string;
  composeText(): string;
  deliver(job: { text: string; remainingMs: number }, begin: () => Promise<boolean>, confirmMs?: number): Promise<Result>;
};
let page: Page;

/** Imitación mínima de WhatsApp Web, con la estructura que usa `page.js`. No es la página real. */
function chat(composeHtml: string, options: { sends?: boolean } = {}) {
  document.body.innerHTML = `<div id="pane-side"></div><div id="main"><div id="log"><div class="message-out">Hola</div></div>
    <footer><div contenteditable="true">${composeHtml}</div><button aria-label="Enviar"><span data-icon="send"></span></button></footer></div>`;
  const clicks = vi.fn(() => {
    if (options.sends === false) return;
    const compose = document.querySelector("footer [contenteditable]")!;
    const bubble = document.createElement("div");
    bubble.className = "message-out";
    bubble.innerHTML = `${compose.innerHTML}<span>10:30</span>`;
    document.querySelector("#log")!.append(bubble);
    compose.innerHTML = "<p><br></p>";
  });
  document.querySelector("button")!.addEventListener("click", clicks);
  return clicks;
}

beforeAll(async () => {
  // @ts-expect-error: script de la extensión, sin tipos.
  await import("../page.js");
  page = (globalThis as unknown as { SocialPilotWhatsApp: Page }).SocialPilotWhatsApp;
});
beforeEach(() => {
  document.body.innerHTML = "";
});

describe("página de WhatsApp Web (imitada)", () => {
  it("distingue lista, sin iniciar sesión y cargando", () => {
    expect(page.pageState()).toBe("loading");
    document.body.innerHTML = '<div data-ref="x"><canvas></canvas></div>';
    expect(page.pageState()).toBe("login");
    chat("");
    expect(page.pageState()).toBe("ready");
  });

  it("envía una vez el texto exacto, con líneas y emojis", async () => {
    const clicks = chat('<p>Llego tarde</p><p>perdón <img alt="😅"></p>');
    const begin = vi.fn(async () => true);
    expect(await page.deliver({ text: "Llego tarde\nperdón 😅", remainingMs: 500 }, begin, 200)).toEqual({ outcome: "sent" });
    expect(clicks).toHaveBeenCalledOnce();
    expect(begin).toHaveBeenCalledOnce();
  });

  it("no presiona enviar si el texto no es el aprobado, si no hay permiso o si falta el botón", async () => {
    const begin = vi.fn(async () => true);
    let clicks = chat("<p>Otra cosa</p>");
    expect(await page.deliver({ text: "Hola", remainingMs: 50 }, begin)).toMatchObject({ outcome: "failed" });
    expect(begin).not.toHaveBeenCalled();
    expect(clicks).not.toHaveBeenCalled();

    clicks = chat("<p>Hola</p>");
    expect(await page.deliver({ text: "Hola", remainingMs: 500 }, async () => false)).toMatchObject({ outcome: "failed" });
    expect(clicks).not.toHaveBeenCalled();

    chat("<p>Hola</p>");
    document.querySelector("button")!.remove();
    expect(await page.deliver({ text: "Hola", remainingMs: 50 }, begin)).toMatchObject({ outcome: "failed", detail: expect.stringContaining("botón") });
  });

  it("dice que es incierto si presionó enviar y el mensaje no aparece, aunque el anterior diga lo mismo", async () => {
    const clicks = chat("<p>Hola</p>", { sends: false });
    clicks.mockImplementation(() => {
      document.querySelector("footer [contenteditable]")!.innerHTML = "";
    });
    expect(await page.deliver({ text: "Hola", remainingMs: 500 }, async () => true, 50)).toMatchObject({ outcome: "uncertain" });
    expect(clicks).toHaveBeenCalledOnce();
  });

  it("avisa si WhatsApp no conoce el número", async () => {
    document.body.innerHTML = '<div id="pane-side"></div><div role="dialog">El número no es válido<button>OK</button></div>';
    expect(await page.deliver({ text: "Hola", remainingMs: 500 }, async () => true)).toMatchObject({ outcome: "failed", detail: expect.stringContaining("número") });
  });
});
