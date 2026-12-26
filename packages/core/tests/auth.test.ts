import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  bearerToken,
  createAccessTicket,
  verifyAccessTicket,
  isHostAllowed,
  isOriginAllowed,
  parseList,
  resolveAccessToken,
  safeTokenEqual,
} from "@social-pilot/core";

describe("resolveAccessToken", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "auth-test-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("uses the environment value and writes nothing", async () => {
    const result = await resolveAccessToken({ envValue: "  from-env-token  ", storageDir: dir, fileName: "a.token" });
    expect(result).toEqual({ token: "from-env-token", source: "env" });
    await expect(fs.readdir(dir)).resolves.toEqual([]);
  });

  it("generates a random token with mode 600 and reuses it afterwards", async () => {
    const first = await resolveAccessToken({ envValue: "", storageDir: dir, fileName: "a.token" });
    expect(first.source).toBe("generated");
    expect(first.token.length).toBeGreaterThanOrEqual(40);

    const stat = await fs.stat(path.join(dir, "a.token"));
    expect(stat.mode & 0o777).toBe(0o600);

    const second = await resolveAccessToken({ envValue: undefined, storageDir: dir, fileName: "a.token" });
    expect(second).toEqual({ token: first.token, source: "file", filePath: path.join(dir, "a.token") });
  });

  it("returns one token when two processes race to create it", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => resolveAccessToken({ envValue: undefined, storageDir: dir, fileName: "a.token" })),
    );
    expect(new Set(results.map((r) => r.token)).size).toBe(1);
  });

  it("refuses a token file that is too short instead of accepting a weak secret", async () => {
    await fs.writeFile(path.join(dir, "a.token"), "123\n");
    await expect(resolveAccessToken({ envValue: undefined, storageDir: dir, fileName: "a.token" })).rejects.toThrow(
      /demasiado corto/,
    );
  });
});

describe("token helpers", () => {
  it("compares tokens of any length without throwing", () => {
    expect(safeTokenEqual("secret", "secret")).toBe(true);
    expect(safeTokenEqual("secret", "secreT")).toBe(false);
    expect(safeTokenEqual("secret", "secret-longer")).toBe(false);
    expect(safeTokenEqual("secret", undefined)).toBe(false);
  });

  it("reads bearer tokens case-insensitively", () => {
    expect(bearerToken("Bearer abc")).toBe("abc");
    expect(bearerToken("bearer  abc ")).toBe("abc");
    expect(bearerToken("Basic abc")).toBeUndefined();
    expect(bearerToken(undefined)).toBeUndefined();
  });

  it("parses comma or space separated lists without duplicates", () => {
    expect(parseList("a, b  c,,a")).toEqual(["a", "b", "c"]);
    expect(parseList(undefined)).toEqual([]);
  });
});

describe("origin and host policy", () => {
  const origins = ["http://localhost:8090", "https://panel.example.com"];

  it("accepts requests without Origin (devices, CLI, other containers)", () => {
    expect(isOriginAllowed(undefined, origins)).toBe(true);
  });

  it("accepts listed origins after normalization and rejects the rest", () => {
    expect(isOriginAllowed("http://LOCALHOST:8090", origins)).toBe(true);
    expect(isOriginAllowed("https://panel.example.com:443", origins)).toBe(true);
    expect(isOriginAllowed("https://evil.example", origins)).toBe(false);
    expect(isOriginAllowed("null", origins)).toBe(false);
    expect(isOriginAllowed("http://localhost:8090", [])).toBe(false);
  });

  it("checks the host name without the port and supports IPv6", () => {
    const hosts = ["localhost", "127.0.0.1", "[::1]", "mcp-http"];
    expect(isHostAllowed("localhost:8788", hosts)).toBe(true);
    expect(isHostAllowed("mcp-http:8788", hosts)).toBe(true);
    expect(isHostAllowed("[::1]:8788", hosts)).toBe(true);
    expect(isHostAllowed("attacker.example:8788", hosts)).toBe(false);
    expect(isHostAllowed(undefined, hosts)).toBe(false);
    expect(isHostAllowed("anything", [])).toBe(true);
  });
});

describe("access tickets", () => {
  it("accepts a fresh ticket signed with the same secret", () => {
    const { ticket, expiresAt } = createAccessTicket("secret-123456789012", "dashboard", 60_000, 1_000);
    expect(expiresAt).toBe(new Date(61_000).toISOString());
    expect(verifyAccessTicket("secret-123456789012", ticket, 2_000)).toEqual({ sub: "dashboard", exp: 61_000 });
  });

  it("rejects expired, tampered or foreign tickets", () => {
    const { ticket } = createAccessTicket("secret-123456789012", "dashboard", 60_000, 1_000);
    expect(verifyAccessTicket("secret-123456789012", ticket, 61_000)).toBeUndefined();
    expect(verifyAccessTicket("other-secret-0000000", ticket, 2_000)).toBeUndefined();
    const [p, body, sig] = ticket.split(".");
    const forged = Buffer.from(JSON.stringify({ sub: "dashboard", exp: 9e15 })).toString("base64url");
    expect(verifyAccessTicket("secret-123456789012", `${p}.${forged}.${sig}`, 2_000)).toBeUndefined();
    expect(verifyAccessTicket("secret-123456789012", `${p}.${body}`, 2_000)).toBeUndefined();
    expect(verifyAccessTicket("secret-123456789012", undefined, 2_000)).toBeUndefined();
    // Un pase válido con partes de más no es el que se firmó.
    expect(verifyAccessTicket("secret-123456789012", `${ticket}.extra`, 2_000)).toBeUndefined();
    expect(verifyAccessTicket("secret-123456789012", "x".repeat(10_000), 2_000)).toBeUndefined();
  });
});
