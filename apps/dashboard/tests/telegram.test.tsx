// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api, type TelegramState } from "../src/api";
import { TelegramTab } from "../src/settings/Telegram";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const state = (overrides: Partial<TelegramState> = {}): TelegramState => ({
  enabled: true,
  approvals: false,
  chat: true,
  requests: [
    { userId: "77", chatId: "77", name: "Ana", username: "ana", code: "ABCD2345", display: "ABCD-2345", createdAt: "2026-12-17T12:00:00Z", expiresAt: "2026-12-17T13:00:00Z" },
  ],
  paired: [{ userId: "42", chatId: "42", name: "Iván", pairedAt: "2026-12-10T12:00:00Z", pairedBy: "panel" }],
  ...overrides,
});

describe("Ajustes > Telegram", () => {
  it("muestra el estado, las solicitudes y las cuentas emparejadas", async () => {
    vi.spyOn(api.telegram, "get").mockResolvedValue(state());
    render(<TelegramTab toast={vi.fn()} />);
    expect(await screen.findByText("Bot activo")).toBeTruthy();
    expect(screen.getByText("Solo conversa")).toBeTruthy();
    expect(screen.getByText(/Código ABCD-2345/)).toBeTruthy();
    expect(screen.getByText("Ana (@ana)")).toBeTruthy();
    expect(screen.getByText("Iván")).toBeTruthy();
  });

  it("aprueba un código tipeado y avisa si no existe", async () => {
    vi.spyOn(api.telegram, "get").mockResolvedValue(state({ requests: [] }));
    const approve = vi.spyOn(api.telegram, "approve").mockRejectedValueOnce(new Error("Ese código no existe o ya venció."));
    const toast = vi.fn();
    render(<TelegramTab toast={toast} />);
    fireEvent.change(await screen.findByLabelText("Código de emparejamiento"), { target: { value: "zzzz-2222" } });
    fireEvent.click(screen.getByRole("button", { name: "Aprobar" }));
    await waitFor(() => expect(approve).toHaveBeenCalledWith("zzzz-2222"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Ese código no existe o ya venció."));
  });

  it("explica cómo activarlo cuando no hay token", async () => {
    vi.spyOn(api.telegram, "get").mockResolvedValue(state({ enabled: false, chat: false, requests: [], paired: [] }));
    render(<TelegramTab toast={vi.fn()} />);
    expect(await screen.findByText("Sin configurar")).toBeTruthy();
    expect(screen.getByText("TELEGRAM_BOT_TOKEN")).toBeTruthy();
  });
});
