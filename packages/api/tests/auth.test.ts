import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { describeDashboardAuth, resolveDashboardAuth } from "../src/auth.js";

describe("resolveDashboardAuth", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "dashboard-auth-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("generates a token on first start so the dashboard is never open by default", async () => {
    const first = await resolveDashboardAuth({}, dir);
    expect(first).toMatchObject({ mode: "token", source: "generated" });

    const second = await resolveDashboardAuth({}, dir);
    expect(second).toMatchObject({ mode: "token", source: "file" });
    expect(second.mode === "token" && first.mode === "token" && second.token === first.token).toBe(true);
  });

  it("prefers DASHBOARD_TOKEN and does not write a file", async () => {
    const auth = await resolveDashboardAuth({ DASHBOARD_TOKEN: "from-env-0123456789" }, dir);
    expect(auth).toEqual({ mode: "token", token: "from-env-0123456789", source: "env" });
    await expect(fs.readdir(dir)).resolves.toEqual([]);
  });

  it("refuses a short DASHBOARD_TOKEN in production, where it could be guessed", async () => {
    await expect(resolveDashboardAuth({ DASHBOARD_TOKEN: "1234", NODE_ENV: "production" }, dir)).rejects.toThrow(/DASHBOARD_TOKEN.*16/);
    await expect(resolveDashboardAuth({ DASHBOARD_TOKEN: "1234" }, dir)).resolves.toMatchObject({ mode: "token", source: "env" });
    await expect(resolveDashboardAuth({ DASHBOARD_TOKEN: "from-env-0123456789", NODE_ENV: "production" }, dir)).resolves.toMatchObject({ source: "env" });
  });

  it("allows disabling auth explicitly, but never in production", async () => {
    await expect(resolveDashboardAuth({ DASHBOARD_AUTH: "off" }, dir)).resolves.toEqual({ mode: "disabled" });
    await expect(resolveDashboardAuth({ DASHBOARD_AUTH: "off", NODE_ENV: "production" }, dir)).rejects.toThrow(
      /no se permite/,
    );
  });

  it("describes where the token came from without printing it", async () => {
    const auth = await resolveDashboardAuth({}, dir);
    const line = describeDashboardAuth(auth);
    expect(line).toContain("dashboard.token");
    if (auth.mode === "token") expect(line).not.toContain(auth.token);
    expect(describeDashboardAuth({ mode: "disabled" })).toMatch(/DESACTIVADA/);
  });
});
