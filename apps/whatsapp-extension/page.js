/* global document, MutationObserver, setTimeout, clearTimeout */
// Lo que depende de cómo está armada la página de WhatsApp Web. Si WhatsApp la cambia, se arregla acá.
// No lee chats ni contactos: mira el cuadro donde se escribe y si el último mensaje propio es el que se mandó.
(() => {
  const COMPOSE = '#main footer [contenteditable="true"]';
  const SEND = '#main footer [data-icon="send"], #main footer [data-icon="wds-ic-send-filled"], #main footer button[aria-label="Enviar"], #main footer button[aria-label="Send"]';
  const OUTGOING = "#main .message-out";
  const DIALOG = '[role="dialog"]';

  /** Texto visible, con los emojis que WhatsApp dibuja como imagen. */
  function textOf(node) {
    if (!node) return "";
    if (node.nodeType === 3) return node.nodeValue ?? "";
    if (node.nodeName === "IMG") return node.getAttribute("alt") ?? "";
    return [...node.childNodes].map(textOf).join("");
  }
  /** Sin espacios ni marcas invisibles: WhatsApp parte las líneas a su manera. */
  const compact = (text) => text.normalize("NFC").replace(/\s|\u200b|\u200c|\u200d|\u200e|\u200f|\u2060|\ufe0f|\ufeff/g, "");

  const compose = () => document.querySelector(COMPOSE);
  const composeText = () => compact(textOf(compose()));

  function pageState() {
    if (document.querySelector("#pane-side")) return "ready";
    if (document.querySelector("[data-ref] canvas, canvas[aria-label]")) return "login";
    return "loading";
  }

  /** Espera a que `check` dé algo, atento a los cambios de la página (en segundo plano los relojes van lentos). */
  function until(check, ms) {
    return new Promise((resolve) => {
      const done = (value) => {
        observer.disconnect();
        clearTimeout(timer);
        resolve(value);
      };
      const look = () => {
        const value = check();
        if (value) done(value);
      };
      const observer = new MutationObserver(look);
      const timer = setTimeout(() => done(check() || undefined), Math.max(0, ms));
      observer.observe(document, { childList: true, subtree: true, characterData: true, attributes: true });
      look();
    });
  }

  /**
   * El chat ya se abrió con el texto puesto. Comprueba que sea exactamente el
   * aprobado, pide permiso y presiona enviar una vez.
   */
  async function deliver(job, begin, confirmMs = 6000) {
    const deadline = Date.now() + job.remainingMs;
    const left = () => deadline - Date.now();
    const wanted = compact(job.text);
    const found = await until(() => {
      if (pageState() === "login") return { error: "WhatsApp Web pide iniciar sesión." };
      if (compose()) return composeText() === wanted ? { ok: true } : undefined;
      // Sin chat abierto, un aviso con botón es "el número no está en WhatsApp"; el de carga no lleva botón.
      return document.querySelector(`${DIALOG} button`) && pageState() === "ready" ? { error: "WhatsApp no abrió ese número: revisa que esté bien." } : undefined;
    }, left());
    if (found?.error) return { outcome: "failed", detail: found.error };
    if (!found) return { outcome: "failed", detail: "El chat no se abrió con el texto aprobado." };

    const button = await until(() => document.querySelector(SEND), Math.min(left(), 5000));
    if (!button) return { outcome: "failed", detail: "No encontré el botón de enviar: puede que WhatsApp Web haya cambiado." };
    const before = document.querySelectorAll(OUTGOING).length;
    const last = () => [...document.querySelectorAll(OUTGOING)].at(-1);
    const previous = last();
    if (!(await begin())) return { outcome: "failed", detail: "El pedido ya no está vigente." };
    // Entre el permiso y el clic nadie pudo cambiar el texto, salvo la persona escribiendo.
    if (composeText() !== wanted) return { outcome: "uncertain", detail: "El texto cambió justo antes de enviar; no presioné el botón." };
    (button.closest("button") ?? button).click();
    const sent = await until(() => {
      const bubble = last();
      const isNew = bubble && (bubble !== previous || document.querySelectorAll(OUTGOING).length > before);
      return composeText() === "" && isNew && compact(textOf(bubble)).includes(wanted);
    }, confirmMs);
    return sent ? { outcome: "sent" } : { outcome: "uncertain", detail: "Presioné enviar, pero no vi el mensaje en el chat." };
  }

  globalThis.SocialPilotWhatsApp = { pageState, composeText, deliver };
})();
