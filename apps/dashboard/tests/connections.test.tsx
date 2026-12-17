// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { TokenStatus } from "../src/api";
import { expiryLabel, TokenWarnings } from "../src/settings/Connections";

const token = (overrides: Partial<TokenStatus>): TokenStatus => ({
  network: "instagram",
  label: "Instagram",
  expiresAt: "2027-01-10T00:00:00.000Z",
  daysLeft: 20,
  state: "ok",
  renew: "Genera un token nuevo de Instagram.",
  ...overrides,
});

describe("aviso de vencimiento de tokens", () => {
  afterEach(cleanup);

  it("resume cuánto falta en una etiqueta corta", () => {
    expect(expiryLabel(token({ state: "expiring", daysLeft: 4 }))).toBe("Vence en 4 días");
    expect(expiryLabel(token({ state: "expiring", daysLeft: 1 }))).toBe("Vence mañana");
    expect(expiryLabel(token({ state: "expiring", daysLeft: 0 }))).toBe("Vence hoy");
    expect(expiryLabel(token({ state: "expired", daysLeft: -3 }))).toBe("Venció");
  });

  it("muestra solo las conexiones que vencen, con cómo renovarlas", () => {
    render(
      <TokenWarnings
        tokens={[
          token({ network: "facebook", label: "Facebook", state: "ok" }),
          token({ state: "expiring", daysLeft: 2 }),
        ]}
      />,
    );
    const callout = screen.getByRole("status");
    expect(callout.textContent).toContain("Instagram: vence en 2 días.");
    expect(callout.textContent).toContain("Genera un token nuevo de Instagram.");
    expect(callout.textContent).not.toContain("Facebook");
  });

  it("no muestra nada si todo está al día", () => {
    const { container } = render(<TokenWarnings tokens={[token({})]} />);
    expect(container.innerHTML).toBe("");
  });
});
