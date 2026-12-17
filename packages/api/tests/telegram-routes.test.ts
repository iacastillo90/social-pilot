/* eslint-disable @typescript-eslint/no-explicit-any -- respuestas JSON en tests */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApprovalsStore, createAuditLog, createDraftLog, FileQuotaStore } from "@social-pilot/core";

import { createApiServer, createTelegramAccessStore, type ApiServer } from "@social-pilot/api";

describe("telegram routes", () => {
  let dir: string;
  let server: ApiServer;
  let base: string;
  let access: ReturnType<typeof createTelegramAccessStore>;

  async function start(withTelegram = true): Promise<void> {
    access = createTelegramAccessStore({ storageDir: dir });
    server = createApiServer({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, {}, "America/Santiago"),
      draftLog: createDraftLog(dir),
      ...(withTelegram ? { telegram: { access, status: { enabled: true, approvals: false, chat: true } } } : {}),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  }

  async function call(method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: await res.json() };
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "telegram-api-"));
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("lista, aprueba y quita cuentas", async () => {
    await start();
    const { request } = await access.request({ userId: "77", chatId: "77", name: "Ana" });
    const listed = await call("GET", "/telegram");
    expect(listed.status).toBe(200);
    expect(listed.json).toMatchObject({ enabled: true, approvals: false, chat: true, paired: [] });
    expect(listed.json.requests[0].display).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    expect((await call("POST", "/telegram/pairing", { code: "ZZZZ-2222" })).status).toBe(404);
    expect((await call("POST", "/telegram/pairing", { code: 5 })).status).toBe(400);
    const approved = await call("POST", "/telegram/pairing", { code: listed.json.requests[0].display });
    expect(approved.status).toBe(200);
    expect(approved.json.paired).toMatchObject({ userId: "77", name: "Ana", pairedBy: "panel" });
    expect(await access.isPaired("77")).toBe(true);
    expect((await call("GET", "/telegram")).json.requests).toEqual([]);

    expect((await call("DELETE", "/telegram/paired/77")).status).toBe(200);
    expect(await access.isPaired("77")).toBe(false);
    expect((await call("DELETE", "/telegram/paired/77")).status).toBe(404);

    const again = await access.request({ userId: "78", chatId: "78", name: "Beto" });
    expect(again.request.code).not.toBe(request.code);
    expect((await call("DELETE", `/telegram/pairing/${again.request.code}`)).status).toBe(200);
    expect((await access.list()).requests).toEqual([]);
  });

  it("responde 501 sin Telegram", async () => {
    await start(false);
    expect((await call("GET", "/telegram")).status).toBe(501);
  });
});
