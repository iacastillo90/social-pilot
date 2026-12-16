import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createDeviceRegistry, DeviceInputError, type DeviceRegistry } from "../src/index.js";

describe("device registry", () => {
  let dir: string;
  let registry: DeviceRegistry;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "devices-"));
    registry = createDeviceRegistry({ storageDir: dir, now: () => new Date("2026-12-16T12:00:00Z") });
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("gives each device its own token and stores only its hash", async () => {
    const living = await registry.create("Living");
    const office = await registry.create("Oficina");
    expect(living.token).toMatch(/^spd_[\w-]{40,}$/);
    expect(living.token).not.toBe(office.token);
    expect(living.device).not.toHaveProperty("tokenHash");
    expect(living.device.tokenHint).toBe(living.token.slice(-4));

    const raw = await fs.readFile(path.join(dir, "assistant", "devices.json"), "utf-8");
    expect(raw).not.toContain(living.token);

    expect((await registry.verify(living.token))?.id).toBe(living.device.id);
    expect((await registry.verify(office.token))?.name).toBe("Oficina");
    expect(await registry.verify("spd_otro")).toBeUndefined();
    expect(await registry.verify(undefined)).toBeUndefined();
  });

  it("revokes a device without touching the others", async () => {
    const a = await registry.create("A");
    const b = await registry.create("B");
    await registry.remove(a.device.id);
    expect(await registry.verify(a.token)).toBeUndefined();
    expect((await registry.verify(b.token))?.id).toBe(b.device.id);
  });

  it("records the last connection and firmware, and validates names", async () => {
    const { device } = await registry.create("  Cocina  ");
    expect(device.name).toBe("Cocina");
    await registry.touch(device.id, "1.0.0 <script>");
    const [listed] = await registry.list();
    expect(listed).toMatchObject({ lastSeenAt: "2026-12-16T12:00:00.000Z", firmware: "1.0.0script" });
    await expect(registry.create("   ")).rejects.toBeInstanceOf(DeviceInputError);
    expect((await registry.rename(device.id, "Cocina nueva")).name).toBe("Cocina nueva");
  });
});
