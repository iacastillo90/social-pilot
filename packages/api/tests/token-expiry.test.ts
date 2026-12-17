import { describe, expect, it } from "vitest";

import { createTokenExpiryCheck, warningKey } from "@social-pilot/api";
import type { CredentialsData, TokenStatus } from "@social-pilot/core";

describe("token-expiry check", () => {
  let now = new Date("2026-12-17T12:00:00Z");
  const inDays = (days: number) => new Date(now.getTime() + days * 86_400_000).toISOString();

  function setup(networks: CredentialsData["networks"]) {
    const keys = new Set<string>();
    const notes: string[] = [];
    let reads = 0;
    const check = createTokenExpiryCheck({
      credentials: {
        read: async () => {
          reads++;
          return { llm: {}, networks };
        },
      },
      notify: async (title, key) => {
        if (keys.has(key)) return null;
        keys.add(key);
        notes.push(title);
        return { id: key };
      },
      now: () => now,
    });
    return { check, notes, reads: () => reads };
  }

  it("avisa de lo que vence y no repite el mismo aviso", async () => {
    now = new Date("2026-12-17T12:00:00Z");
    const { check, notes, reads } = setup({
      facebook: { pageAccessToken: "t", tokenExpiresAt: inDays(3) },
      instagram: { accessToken: "t", tokenExpiresAt: inDays(60) },
    });
    expect((await check()).map((s) => s.network)).toEqual(["facebook"]);
    expect(notes).toEqual([expect.stringContaining("La conexión con Facebook vence en 3 días")]);

    // Dentro de la misma hora no vuelve a leer las credenciales.
    expect(await check()).toEqual([]);
    expect(reads()).toBe(1);

    // Una hora después revisa de nuevo, pero el aviso ya estaba.
    now = new Date(now.getTime() + 3_600_000);
    expect(await check()).toEqual([]);
    expect(reads()).toBe(2);
    expect(notes).toHaveLength(1);
  });

  it("separa el aviso previo, el del último día y el del vencimiento", () => {
    const status = (daysLeft: number, state: TokenStatus["state"]): TokenStatus => ({
      network: "tiktok",
      label: "TikTok",
      expiresAt: "2027-01-10T00:00:00.000Z",
      daysLeft,
      state,
      renew: "",
    });
    expect(warningKey(status(5, "expiring"))).toBe("token:tiktok:soon:2027-01-10");
    expect(warningKey(status(1, "expiring"))).toBe("token:tiktok:last-day:2027-01-10");
    expect(warningKey(status(-1, "expired"))).toBe("token:tiktok:expired:2027-01-10");
  });
});
