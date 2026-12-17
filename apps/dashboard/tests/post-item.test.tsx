// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api, type Action, type AppConfig } from "../src/api";
import { PostItem } from "../src/hoy/PostItem";

const config = (publishing: boolean): AppConfig => ({
  timezone: "America/Santiago",
  actionTtlMinutes: 1440,
  publishingEnabled: publishing,
  authRequired: true,
});

const action = (overrides: Partial<Action> = {}): Action => ({
  id: "act-1",
  type: "publish_post",
  payload: { text: "Hoy lancé social-pilot.", visibility: "PUBLIC" },
  payloadHash: "hash-1",
  status: "pending",
  createdAt: "2026-12-17T10:00:00.000Z",
  expiresAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
  ...overrides,
});

function setup(props: { action?: Action; publishing?: boolean; first?: boolean } = {}) {
  const onDecide = vi.fn();
  const onEdited = vi.fn();
  const toast = vi.fn();
  render(
    <PostItem
      action={props.action ?? action()}
      config={config(props.publishing ?? false)}
      name="Ivan"
      first={props.first ?? true}
      onDecide={onDecide}
      onEdited={onEdited}
      toast={toast}
    />,
  );
  return { onDecide, onEdited, toast };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PostItem", () => {
  it("approves without publishing while the network is not connected", () => {
    const { onDecide } = setup();
    expect(screen.getByText("Publicación para revisar")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Aprobar" }));
    expect(onDecide).toHaveBeenCalledWith("approve");
  });

  it("approves and publishes in one step when the network is ready", () => {
    const { onDecide } = setup({ publishing: true });
    fireEvent.click(screen.getByRole("button", { name: /Aprobar y publicar/ }));
    expect(onDecide).toHaveBeenCalledWith("publish");
  });

  it("asks why before rejecting and sends the reason", () => {
    const { onDecide } = setup();
    fireEvent.click(screen.getByRole("button", { name: /Rechazar/ }));
    const reasons = screen.getByRole("group", { name: "¿Por qué la rechazas?" });
    expect(reasons).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sin motivo" }));
    expect(onDecide).toHaveBeenCalledWith("reject");
  });

  it("uses keyboard shortcuts only on the first card and never while typing", () => {
    const { onDecide } = setup();
    fireEvent.keyDown(document.body, { key: "a" });
    expect(onDecide).toHaveBeenCalledWith("approve");

    onDecide.mockClear();
    fireEvent.keyDown(document.body, { key: "a", ctrlKey: true });
    expect(onDecide).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: "e" });
    const area = screen.getByLabelText("Texto de la publicación");
    fireEvent.keyDown(area, { key: "a" });
    expect(onDecide).not.toHaveBeenCalled();
  });

  it("ignores shortcuts on cards that are not first", () => {
    const { onDecide } = setup({ first: false });
    fireEvent.keyDown(window, { key: "a" });
    expect(onDecide).not.toHaveBeenCalled();
  });

  it("saves an edit through the API, which resets the approval", async () => {
    const edit = vi.spyOn(api, "edit").mockResolvedValue(action({ payloadHash: "hash-2" }));
    const { onEdited, toast } = setup();
    fireEvent.click(screen.getByRole("button", { name: /Editar/ }));

    const save = screen.getByRole("button", { name: "Guardar cambios" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Texto de la publicación"), { target: { value: "  Texto nuevo.  " } });
    await act(async () => {
      fireEvent.click(save);
    });

    expect(edit).toHaveBeenCalledWith(expect.objectContaining({ id: "act-1" }), { text: "Texto nuevo.", visibility: "PUBLIC", imageMediaId: null }, "Ivan");
    expect(onEdited).toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith("Cambios guardados. Ahora apruebas el texto nuevo.");
  });

  it("shows the API error and keeps editing when the save fails", async () => {
    vi.spyOn(api, "edit").mockRejectedValue(new Error("Vuelve a leerlo"));
    const { onEdited, toast } = setup();
    fireEvent.click(screen.getByRole("button", { name: /Editar/ }));
    fireEvent.change(screen.getByLabelText("Texto de la publicación"), { target: { value: "Otro texto" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Guardar cambios" }));
    });
    expect(toast).toHaveBeenCalledWith("Vuelve a leerlo", { tone: "error" });
    expect(onEdited).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Texto de la publicación")).toBeTruthy();
  });

  it("offers to publish an approved post only once the network is connected", () => {
    setup({ action: action({ status: "approved" }) });
    expect(screen.getByText("Aprobada, falta publicar")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Publicar ahora/ })).toBeNull();
    expect(screen.getByRole("link", { name: "Ajustes" }).getAttribute("href")).toBe("#/ajustes/conexiones");
  });

  it("does not offer editing for a message", () => {
    setup({ action: action({ type: "send_message", network: "whatsapp", payload: { text: "Hola", visibility: "PUBLIC", to: "56911112222" } }) });
    expect(screen.getByText("Mensaje para revisar")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Editar/ })).toBeNull();
    expect(screen.getByText(/Para \+56911112222/)).toBeTruthy();
  });
});
