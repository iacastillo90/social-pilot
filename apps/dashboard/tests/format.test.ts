import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { humanError } from "../src/api";
import { deliveryLabel } from "../src/networks";
import { publishedUrl } from "../src/views";
import type { Action } from "../src/api";
import { formatDay, formatWhen, isExpiringSoon, personName, scheduleSuggestions, timeLeft, toLocalInput } from "../src/format";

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

describe("scheduling helpers", () => {
  it("suggests tonight only when there is time left, plus tomorrow and Monday", () => {
    const wedMorning = new Date(2026, 11, 9, 10, 0); // miércoles
    expect(scheduleSuggestions(wedMorning).map((s) => s.label)).toEqual(["Hoy, 18:00", "Mañana, 9:00", "Lunes, 9:00"]);
    const wedLate = new Date(2026, 11, 9, 17, 45);
    expect(scheduleSuggestions(wedLate).map((s) => s.label)).toEqual(["Mañana, 9:00", "Lunes, 9:00"]);
    const sundayNight = new Date(2026, 11, 13, 20, 0);
    expect(scheduleSuggestions(sundayNight).map((s) => s.label)).toEqual(["Mañana, 9:00"]);
    for (const s of scheduleSuggestions(wedMorning)) expect(s.at.getTime()).toBeGreaterThan(wedMorning.getTime());
  });

  it("formats when a post goes out in plain words", () => {
    const now = new Date(2026, 11, 9, 10, 0);
    expect(formatWhen(new Date(2026, 11, 9, 18, 0).toISOString(), now)).toMatch(/^hoy a las/);
    expect(formatWhen(new Date(2026, 11, 10, 9, 0).toISOString(), now)).toMatch(/^mañana a las/);
    expect(toLocalInput(new Date(2026, 0, 5, 7, 3))).toBe("2026-01-05T07:03");
  });
});

describe("lo publicado", () => {
  it("un video de TikTok no figura como publicado hasta que TikTok lo confirma", () => {
    expect(deliveryLabel({ status: "executed", delivery: { state: "processing" } })?.[0]).toBe("TikTok la está procesando");
    expect(deliveryLabel({ status: "executed", delivery: { state: "unknown" } })?.[0]).toBe("TikTok no confirmó");
    expect(deliveryLabel({ status: "executed", delivery: { state: "published" } })).toBeUndefined();
    expect(deliveryLabel({ status: "failed", delivery: { state: "rejected" } })).toBeUndefined();
    expect(deliveryLabel({ status: "executed" })).toBeUndefined();
  });

  it("enlaza el mensaje del canal de Telegram y nada fuera de las redes conocidas", () => {
    const action = (url: string) => ({ type: "publish_post", payload: { network: "telegram" }, network: "telegram", result: { url } }) as unknown as Action;
    expect(publishedUrl(action("https://t.me/micanal/7"))).toBe("https://t.me/micanal/7");
    expect(publishedUrl(action("https://t.me.example.com/7"))).toBeUndefined();
  });
});
