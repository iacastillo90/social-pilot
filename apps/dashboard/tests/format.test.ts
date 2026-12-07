import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { humanError } from "../src/api";
import { formatDay, isExpiringSoon, personName, timeLeft } from "../src/format";

describe("humanError", () => {
  it("translates backend errors into Spanish with a next step", () => {
    expect(humanError("Daily quota reached for publish_post. Try again tomorrow or raise the limit.")).toMatch(/límite diario/);
    expect(humanError("Cannot approve action: action has expired")).toMatch(/venció/);
    expect(humanError("Cannot approve action: payload hash does not match what was reviewed")).toMatch(/texto cambió/);
    expect(humanError("No adapter configured for execution. Connect LinkedIn…")).toMatch(/Conéctalo en Configuración/);
    expect(humanError("Failed to fetch")).toMatch(/servidor/);
  });

  it("keeps unknown messages and hides 5xx details", () => {
    expect(humanError("Algo específico")).toBe("Algo específico");
    expect(humanError("boom", 500)).toMatch(/servidor tuvo un problema/);
  });
});

describe("personName", () => {
  it("drops the technical channel suffix", () => {
    expect(personName("Iván (dashboard)")).toBe("Iván");
    expect(personName("sin nombre (dashboard)")).toBe("");
    expect(personName(undefined)).toBe("");
  });
});

describe("expiry", () => {
  beforeEach(() => vi.useFakeTimers().setSystemTime(new Date("2026-12-07T12:00:00Z")));
  afterEach(() => vi.useRealTimers());

  it("describes the time left in minutes, hours or days", () => {
    expect(timeLeft("2026-12-07T12:30:00Z")).toBe("vence en 30 min");
    expect(timeLeft("2026-12-07T17:00:00Z")).toBe("vence en 5 h");
    expect(timeLeft("2026-12-09T12:00:00Z")).toBe("vence en 2 días");
    expect(timeLeft("2026-12-07T11:00:00Z")).toBe("vencida");
  });

  it("flags only what expires within two hours", () => {
    expect(isExpiringSoon("2026-12-07T13:00:00Z")).toBe(true);
    expect(isExpiringSoon("2026-12-08T12:00:00Z")).toBe(false);
    expect(isExpiringSoon("2026-12-07T11:00:00Z")).toBe(false);
  });

  it("formats a calendar day without shifting it by time zone", () => {
    expect(formatDay("2026-12-07")).toMatch(/7 de diciembre/);
  });
});
