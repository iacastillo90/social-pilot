/* eslint-disable @typescript-eslint/no-explicit-any -- respuestas JSON en tests */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createApprovalsStore,
  createAuditLog,
  createDraftLog,
  createLogger,
  FileQuotaStore,
  type ApprovalsStore,
} from "@social-pilot/core";

import { createApiServer } from "@social-pilot/api";

describe("API error handling", () => {
  let dir: string;
  let base: string;
  let close: (() => Promise<void>) | undefined;
  let logged: string[] = [];

  async function start(approvalsStore: ApprovalsStore = createApprovalsStore(dir)) {
    const server = createApiServer({
      approvalsStore,
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, { publish_post: 5, message_reply: 5, profile_update: 5 }, "America/Santiago"),
      draftLog: createDraftLog(dir),
      resolvePublisher: () => Promise.resolve(undefined),
      logger: createLogger({ service: "api", write: (line) => logged.push(line) }),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    close = () => new Promise((resolve) => server.close(() => resolve()));
  }

  const post = (url: string, body: unknown) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "api-errors-"));
    logged = [];
  });

  afterEach(async () => {
    await close?.();
    close = undefined;
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("tags every response with a request id", async () => {
    await start();
    const res = await fetch(`${base}/actions`);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("sends security headers on every response, also the public ones and errors", async () => {
    await start();
    for (const url of [`${base}/health`, `${base}/actions`, `${base}/nope`]) {
      const res = await fetch(url);
      expect(res.headers.get("x-content-type-options"), url).toBe("nosniff");
      expect(res.headers.get("x-frame-options"), url).toBe("DENY");
      expect(res.headers.get("referrer-policy"), url).toBe("no-referrer");
      expect(res.headers.get("content-security-policy"), url).toContain("frame-ancestors 'none'");
      expect(res.headers.get("content-security-policy"), url).toContain("default-src 'none'");
    }
  });

  it("hides unexpected errors behind a generic 500 and logs them with the request id", async () => {
    const real = createApprovalsStore(dir);
    const broken: ApprovalsStore = Object.assign(Object.create(real) as ApprovalsStore, {
      list: () => Promise.reject(new Error("disk path /secret/leak exploded")),
    });
    await start(broken);

    const res = await fetch(`${base}/actions`);
    expect(res.status).toBe(500);
    const body: any = await res.json();
    expect(body.error).toBe("Error interno del servidor");
    expect(JSON.stringify(body)).not.toContain("/secret/leak");
    expect(body.requestId).toBe(res.headers.get("x-request-id"));

    const entry = JSON.parse(logged.find((l) => l.includes(body.requestId)) ?? "{}");
    expect(entry).toMatchObject({ level: "error", service: "api", requestId: body.requestId, method: "GET", path: "/api/actions" });
    expect(entry.error.message).toContain("/secret/leak");
  });

  it("maps a missing action to 404 and a publish without adapter to 502", async () => {
    await start();
    const missing = await post(`${base}/actions/does-not-exist/execute`, {});
    expect(missing.status).toBe(404);

    const created: any = await (await post(`${base}/posts`, { text: "Hola", visibility: "PUBLIC" })).json();
    await post(`${base}/actions/${created.id}/approve`, { payloadHash: created.payloadHash, reviewer: "ivan" });
    const executed = await post(`${base}/actions/${created.id}/execute`, {});
    expect(executed.status).toBe(502);
    expect(((await executed.json()) as any).error).toMatch(/No adapter configured/);
  });
});

describe("readiness endpoint", () => {
  let dir: string;
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await close?.();
    close = undefined;
    await fs.chmod(dir, 0o700).catch(() => undefined);
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function start(withToken: boolean) {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "api-ready-"));
    const server = createApiServer({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, { publish_post: 5, message_reply: 5, profile_update: 5 }, "America/Santiago"),
      draftLog: createDraftLog(dir),
      storageDir: dir,
      authToken: withToken ? "secret-token" : undefined,
      logger: createLogger({ service: "api", write: () => undefined }),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    close = () => new Promise((resolve) => server.close(() => resolve()));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  }

  it("answers without the dashboard token when storage works", async () => {
    const base = await start(true);
    const res = await fetch(`${base}/ready`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, checks: { actions: "ok", storage: "ok" } });
  });

  it("answers 503 when the storage folder cannot be written", async () => {
    if (process.getuid?.() === 0) return; // root escribe igual: la prueba no aplica
    const base = await start(false);
    await fs.chmod(dir, 0o500);
    const res = await fetch(`${base}/ready`);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { checks: { storage: string } }).checks.storage).toBe("fail");
  });
});
