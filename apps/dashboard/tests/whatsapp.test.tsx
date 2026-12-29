// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api, type Action, type WhatsAppDraft } from "../src/api";
import { actionIdOf } from "../src/chat-state";
import { ActionCard, WhatsAppCard } from "../src/Chat";
import { WhatsAppItem } from "../src/hoy/DraftItems";
import { whatsappLink } from "../src/whatsapp";

const draft = (extra: Partial<WhatsAppDraft> = {}): WhatsAppDraft => ({
  id: "d1",
  kind: "whatsapp_link",
  createdAt: "2026-12-29T10:00:00.000Z",
  to: "56912345678",
  contactName: "Juan",
  draft: "Llego tarde & con frío\n¿me esperas? 100% #ya",
  ...extra,
});
const LINK = "https://wa.me/56912345678?text=Llego%20tarde%20%26%20con%20fr%C3%ADo%0A%C2%BFme%20esperas%3F%20100%25%20%23ya";

afterEach(cleanup);

describe("mensaje listo para WhatsApp", () => {
  it("arma el enlace oficial con el texto entero, con o sin número", () => {
    expect(whatsappLink(draft())).toBe(LINK);
    expect(new URL(LINK).searchParams.get("text")).toBe(draft().draft);
    expect(whatsappLink({ draft: "Hola" })).toBe("https://wa.me/?text=Hola");
  });

  it("en Hoy muestra a quién va y abrirlo no lo da por enviado", () => {
    const onDone = vi.fn();
    render(<WhatsAppItem draft={draft()} onDone={onDone} toast={vi.fn()} />);
    expect(screen.getByText("WhatsApp para Juan")).toBeTruthy();
    expect(screen.getByText("+56912345678")).toBeTruthy();
    const link = screen.getByRole("link", { name: /Abrir en WhatsApp/ });
    expect(link.getAttribute("href")).toBe(LINK);
    link.addEventListener("click", (e) => e.preventDefault()); // Nada sale a internet en los tests.
    fireEvent.click(link);
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Marcar como enviado/ }));
    expect(onDone).toHaveBeenCalledOnce();
  });

  it("en el chat el botón desaparece cuando ya se marcó como enviado", () => {
    const { rerender } = render(<WhatsAppCard draft={draft()} toast={vi.fn()} onChanged={vi.fn()} />);
    expect(screen.getByRole("link", { name: /Abrir en WhatsApp/ }).getAttribute("href")).toBe(LINK);
    rerender(<WhatsAppCard draft={draft({ doneAt: "2026-12-29T11:00:00.000Z" })} toast={vi.fn()} onChanged={vi.fn()} />);
    expect(screen.queryByRole("link", { name: /Abrir en WhatsApp/ })).toBeNull();
    expect(screen.getByText("Marcado como enviado")).toBeTruthy();
  });
});

describe("envío por la sesión de WhatsApp Web", () => {
  const action = (extra: Partial<Action["payload"]> = {}) =>
    ({
      id: "3b0c9d3e-1111-4222-8333-444455556666",
      type: "connector_call",
      network: null,
      payload: { text: "", visibility: "PUBLIC", connector: "wa", connectorName: "WhatsApp Web", tool: "whatsapp_web_send", args: { to: "56912345678", contactName: "Juan", text: "Llego tarde" }, ...extra },
      payloadHash: "h",
      status: "pending",
      createdAt: "2026-12-29T10:00:00.000Z",
      expiresAt: "2026-12-29T12:00:00.000Z",
    }) as Action;

  it("reconoce la acción que quedó en la cola", () => {
    expect(actionIdOf(`Quedó en la cola de aprobación (acción ${action().id}). No se ejecutó todavía`)).toBe(action().id);
    expect(actionIdOf("Reunión el lunes")).toBeUndefined();
  });

  it("pregunta con el destinatario y el texto a la vista, y solo envía con el sí", () => {
    const run = vi.spyOn(api, "approveAndRun").mockResolvedValue(action());
    render(<ActionCard action={action()} toast={vi.fn()} onChanged={vi.fn()} />);
    expect(screen.getByText("¿Lo envío a Juan por tu WhatsApp Web?")).toBeTruthy();
    expect(screen.getByText("56912345678")).toBeTruthy();
    expect(screen.getByText("Llego tarde")).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sí, enviar" }));
    expect(run).toHaveBeenCalledOnce();
    run.mockRestore();
  });

  it("no decide en el chat otras llamadas a conectores", () => {
    const { container } = render(<ActionCard action={action({ tool: "create_event" })} toast={vi.fn()} onChanged={vi.fn()} />);
    expect(container.innerHTML).toBe("");
  });
});
