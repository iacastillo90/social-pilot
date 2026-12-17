// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Action } from "../src/api";
import { changedDecisions, connectorIdFrom } from "../src/connectors";
import { ConnectorItem } from "../src/hoy/ConnectorItem";
import { actionText, targetLabel } from "../src/networks";

const action = (overrides: Partial<Action> = {}): Action => ({
  id: "act-9",
  type: "connector_call",
  network: null,
  payload: {
    text: "",
    visibility: "PUBLIC",
    connector: "cal",
    connectorName: "Calendario",
    tool: "create_event",
    args: { title: "Dentista" },
    summary: "Calendario · create_event\ntitle: Dentista\nstart: 2026-12-20T10:00",
  } as Action["payload"],
  payloadHash: "hash-9",
  status: "pending",
  createdAt: "2026-12-17T10:00:00.000Z",
  expiresAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
  ...overrides,
});

afterEach(cleanup);

describe("conectores en el panel", () => {
  it("arma el id desde el nombre como lo acepta el servidor", () => {
    expect(connectorIdFrom("Calendario de Ñuñoa")).toBe("calendario-de-nunoa");
    expect(connectorIdFrom("  2 GitHub!! ")).toBe("github");
    expect(connectorIdFrom("x")).toBe("");
    expect(connectorIdFrom("Un nombre muy largo para un conector")).toBe("un-nombre-muy-largo-para");
  });

  it("solo manda los permisos que cambiaron", () => {
    const tools = [
      { name: "a", description: "", decision: "allow" as const, defaultDecision: "allow" as const, readOnly: true },
      { name: "b", description: "", decision: "approve" as const, defaultDecision: "approve" as const, readOnly: false },
    ];
    expect(changedDecisions(tools, { a: "allow", b: "deny" })).toEqual({ b: "deny" });
    expect(changedDecisions(tools, {})).toEqual({});
  });

  it("muestra el destino y el texto de una acción de conector sin inventar una red", () => {
    expect(targetLabel(action())).toBe("Calendario");
    expect(actionText(action())).toMatch(/^Calendario · create_event/);
    const post = action({ type: "publish_post", network: "facebook", payload: { text: "Hola", visibility: "PUBLIC" } });
    expect(targetLabel(post)).toBe("Facebook");
    expect(actionText(post)).toBe("Hola");
  });

  it("la tarjeta de Hoy muestra cada argumento y aprueba y ejecuta con un botón", () => {
    const onDecide = vi.fn();
    render(<ConnectorItem action={action()} onDecide={onDecide} />);
    expect(screen.getByText("Calendario · create_event")).toBeTruthy();
    expect(screen.getByText("title").nextElementSibling?.textContent).toBe("Dentista");
    fireEvent.click(screen.getByRole("button", { name: /Aprobar y ejecutar/ }));
    expect(onDecide).toHaveBeenCalledWith("publish");
    fireEvent.click(screen.getByRole("button", { name: /Rechazar/ }));
    fireEvent.click(screen.getByRole("button", { name: "Datos equivocados" }));
    expect(onDecide).toHaveBeenLastCalledWith("reject", "Datos equivocados");
  });

  it("muestra los argumentos completos aunque el resumen los corte", () => {
    const long = "x".repeat(500);
    render(<ConnectorItem action={action({ payload: { ...action().payload, args: { body: long, to: ["ana@example.com"] }, summary: "Correo · send\nbody: xxx…" } })} onDecide={vi.fn()} />);
    expect(screen.getByText("body").nextElementSibling?.textContent).toBe(long);
    expect(screen.getByText("to").nextElementSibling?.textContent).toContain("ana@example.com");
  });

  it("una acción aprobada ofrece ejecutarla ahora", () => {
    const onDecide = vi.fn();
    render(<ConnectorItem action={action({ status: "approved" })} onDecide={onDecide} />);
    expect(screen.getByText("Aprobada, falta ejecutar")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Ejecutar ahora/ }));
    expect(onDecide).toHaveBeenCalledWith("publish");
  });
});
