import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createCredentialsStore,
  createPlanner,
  expiryFrom,
  isValidCredentialDate,
  tokenStatuses,
  tokenWarning,
  ValidationError,
} from "@social-pilot/core";

const NOW = new Date("2026-12-17T12:00:00Z");
const inDays = (days: number) => new Date(NOW.getTime() + days * 86_400_000).toISOString();

describe("tokenStatuses", () => {
  it("clasifica cada red conectada según cuánto le falta", () => {
    const statuses = tokenStatuses(
      {
        facebook: { pageAccessToken: "t", tokenExpiresAt: inDays(30) },
        instagram: { accessToken: "t", tokenExpiresAt: inDays(3.5) },
        whatsapp: { accessToken: "t", tokenExpiresAt: inDays(-1) },
      },
      NOW,
    );
    expect(statuses.map((s) => [s.network, s.state, s.daysLeft])).toEqual([
      ["facebook", "ok", 30],
      ["instagram", "expiring", 3],
      ["whatsapp", "expired", -1],
    ]);
  });

  it("omite redes sin token o sin una fecha válida", () => {
    expect(
      tokenStatuses(
        {
          facebook: { tokenExpiresAt: inDays(1) },
          instagram: { accessToken: "t" },
          tiktok: { accessToken: "t", tokenExpiresAt: "no es fecha" },
        },
        NOW,
      ),
    ).toEqual([]);
  });

  it("con LinkedIn cuenta el refresh token, que renueva solo el de acceso", () => {
    const [linkedin] = tokenStatuses(
      { linkedin: { accessToken: "t", refreshToken: "r", tokenExpiresAt: inDays(1), refreshTokenExpiresAt: inDays(200) } },
      NOW,
    );
    expect(linkedin).toMatchObject({ state: "ok", daysLeft: 200 });

    const [withoutRefresh] = tokenStatuses({ linkedin: { accessToken: "t", tokenExpiresAt: inDays(1) } }, NOW);
    expect(withoutRefresh).toMatchObject({ state: "expiring", daysLeft: 1 });
    expect(withoutRefresh?.renew).toContain("Conectar con LinkedIn");
  });
});

describe("tokenWarning", () => {
  const status = (expiresAt: string) => tokenStatuses({ instagram: { accessToken: "t", tokenExpiresAt: expiresAt } }, NOW)[0]!;

  it("dice cuándo vence y cómo renovarla", () => {
    expect(tokenWarning(status(inDays(40)))).toBeNull();
    expect(tokenWarning(status(inDays(5.2)))).toBe(
      "La conexión con Instagram vence en 5 días. Genera un token nuevo de Instagram, pégalo en Ajustes > Conexiones y actualiza la fecha.",
    );
    expect(tokenWarning(status(inDays(1.5)))).toContain("vence mañana");
    expect(tokenWarning(status(inDays(0.5)))).toContain("vence hoy");
    expect(tokenWarning(status(inDays(-2)))).toMatch(/^La conexión con Instagram venció: no se puede publicar ahí\./);
  });
});

describe("expiryFrom", () => {
  it("suma los segundos de OAuth y descarta valores inválidos", () => {
    expect(expiryFrom(NOW.getTime(), 86_400)).toBe(inDays(1));
    expect(expiryFrom(NOW.getTime(), undefined)).toBeNull();
    expect(expiryFrom(NOW.getTime(), "3600")).toBeNull();
    expect(expiryFrom(NOW.getTime(), -5)).toBeNull();
  });
});

describe("fechas en credenciales", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "token-expiry-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("acepta AAAA-MM-DD o ISO y rechaza fechas imposibles", () => {
    expect(isValidCredentialDate("2027-02-15")).toBe(true);
    expect(isValidCredentialDate("2027-02-15T10:00:00.000Z")).toBe(true);
    expect(isValidCredentialDate("2027-02-30")).toBe(false);
    expect(isValidCredentialDate("15/02/2027")).toBe(false);
    expect(isValidCredentialDate("")).toBe(false);
  });

  it("valida el campo de fecha al guardar y deja borrarlo", async () => {
    const store = createCredentialsStore(dir, undefined);
    await expect(store.updateNetwork("instagram", { tokenExpiresAt: "mañana" })).rejects.toBeInstanceOf(ValidationError);
    await store.updateNetwork("instagram", { accessToken: "t", tokenExpiresAt: "2027-02-15" });
    expect((await store.read()).networks.instagram?.tokenExpiresAt).toBe("2027-02-15");
    await store.updateNetwork("instagram", { tokenExpiresAt: null });
    expect((await store.read()).networks.instagram?.tokenExpiresAt).toBeUndefined();
  });

  it("un aviso del sistema con la misma clave se deja una sola vez", async () => {
    const planner = createPlanner({ storageDir: dir, timeZone: "America/Santiago", now: () => NOW });
    const first = await planner.notifications.notify("La conexión con Instagram vence mañana.", "token:instagram:last-day:2026-12-18");
    const again = await planner.notifications.notify("La conexión con Instagram vence mañana.", "token:instagram:last-day:2026-12-18");
    expect(first).toMatchObject({ kind: "system", refId: "token:instagram:last-day:2026-12-18" });
    expect(again).toBeNull();
    expect(await planner.notifications.list({})).toHaveLength(1);
    expect((await planner.notifications.claim("voice")).map((n) => n.kind)).toEqual(["system"]);
  });
});
