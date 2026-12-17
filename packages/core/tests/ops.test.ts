import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { checkReadiness, createLogger, parseLogLevel, probeStorage, startPeriodic } from "@social-pilot/core";

describe("createLogger", () => {
  it("writes one JSON line with time, level, service, message and fields", () => {
    const lines: string[] = [];
    const logger = createLogger({ service: "api", write: (l) => lines.push(l), now: () => new Date("2026-12-17T00:00:00Z") });
    logger.child({ requestId: "r1" }).info("hola", { count: 2, skip: undefined });
    expect(JSON.parse(lines[0] ?? "")).toEqual({
      time: "2026-12-17T00:00:00.000Z",
      level: "info",
      service: "api",
      msg: "hola",
      requestId: "r1",
      count: 2,
    });
  });

  it("drops lines under the level and serializes errors", () => {
    const lines: string[] = [];
    const logger = createLogger({ service: "api", level: "warn", write: (l) => lines.push(l) });
    logger.info("hidden");
    logger.error("boom", { error: new TypeError("bad") });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "").error).toMatchObject({ name: "TypeError", message: "bad" });
  });

  it("parses LOG_LEVEL with info as the default", () => {
    expect(parseLogLevel("DEBUG")).toBe("debug");
    expect(parseLogLevel("loud")).toBe("info");
    expect(parseLogLevel(undefined)).toBe("info");
  });
});

describe("startPeriodic", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("never starts a task again while it is still running", async () => {
    let release: () => void = () => undefined;
    let starts = 0;
    const runner = startPeriodic(
      [
        {
          name: "slow",
          run: () => {
            starts += 1;
            return new Promise<void>((resolve) => {
              release = resolve;
            });
          },
        },
      ],
      60_000,
    );
    const first = runner.tick();
    await runner.tick();
    await runner.tick();
    expect(starts).toBe(1);
    release();
    await first;
    const again = runner.tick();
    expect(starts).toBe(2);
    release();
    await again;
    runner.stop();
  });

  it("logs a failing task and keeps the others running", async () => {
    const lines: string[] = [];
    let ran = 0;
    const runner = startPeriodic(
      [
        { name: "bad", run: () => Promise.reject(new Error("disk")) },
        { name: "good", run: () => Promise.resolve(void (ran += 1)) },
      ],
      60_000,
      createLogger({ service: "api", write: (l) => lines.push(l) }),
    );
    await runner.tick();
    runner.stop();
    expect(ran).toBe(1);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({ msg: "periodic task failed", task: "bad" });
  });
});

describe("readiness", () => {
  it("reports each check and hides the failure detail", async () => {
    const lines: string[] = [];
    const result = await checkReadiness(
      [
        { name: "ok", check: () => Promise.resolve() },
        { name: "disk", check: () => Promise.reject(new Error("EACCES /data")) },
      ],
      createLogger({ service: "api", write: (l) => lines.push(l) }),
    );
    expect(result).toEqual({ ok: false, checks: { ok: "ok", disk: "fail" } });
    expect(lines[0]).toContain("EACCES /data");
  });

  it("probes a writable storage folder and leaves nothing behind", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "probe-"));
    await probeStorage(dir);
    expect(await fs.readdir(dir)).toEqual([]);
    await fs.rm(dir, { recursive: true, force: true });
    await expect(probeStorage(path.join(dir, "missing", "\0bad"))).rejects.toThrow();
  });
});
