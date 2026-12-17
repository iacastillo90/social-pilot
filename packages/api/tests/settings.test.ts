/* eslint-disable @typescript-eslint/no-explicit-any -- respuestas JSON en tests */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createPublisherResolver } from "@social-pilot/adapters";
import {
  createApprovalsStore,
  createAuditLog,
  createCredentialsStore,
  createDraftLog,
  FileQuotaStore,
} from "@social-pilot/core";

import { createApiServer } from "@social-pilot/api";

const json = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

describe("settings API", () => {
  let dir: string;
  let base: string;
  let close: () => Promise<void>;
  let external: { url: string; init?: RequestInit }[];

  const fakeFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    external.push({ url, ...(init ? { init } : {}) });
    if (url === "https://llm.test/v1/models") {
      return new Response(JSON.stringify({ data: [{ id: "model-a" }, { id: "model-b" }] }), { status: 200 });
    }
    if (url === "https://li.test/token") {
      return new Response(
        JSON.stringify({
          access_token: "AQV-new-access-token",
          expires_in: 5_184_000,
          refresh_token: "AQX-refresh-token",
          refresh_token_expires_in: 31_536_000,
        }),
        { status: 200 },
      );
    }
    if (url === "https://li-api.test/v2/userinfo") {
      return new Response(JSON.stringify({ sub: "abc123", name: "Ivan" }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  async function start(authToken?: string) {
    const credentials = createCredentialsStore(dir, undefined);
    const server = createApiServer({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, { publish_post: 5, message_reply: 5, profile_update: 5 }, "America/Santiago"),
      draftLog: createDraftLog(dir),
      credentials,
      resolvePublisher: createPublisherResolver(credentials, {}),
      publicUrl: "http://localhost:8090",
      fetchFn: fakeFetch,
      linkedinUrls: { auth: "https://li.test/auth", token: "https://li.test/token", api: "https://li-api.test" },
      authToken,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    close = () => new Promise((resolve) => server.close(() => resolve()));
  }

  const send = (method: string, url: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(url, { method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "settings-test-"));
    external = [];
  });

  afterEach(async () => {
    await close?.();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("saves LLM settings and only ever returns the key masked", async () => {
    await start();
    const saved = await send("PUT", `${base}/settings/llm`, {
      provider: "openai",
      baseUrl: "https://llm.test/v1",
      model: "model-a",
      apiKey: "sk-test-secret-WXYZ",
    });
    expect(saved.status).toBe(200);
    const text = await saved.text();
    expect(text).not.toContain("sk-test-secret");
    expect(JSON.parse(text).credentials.llm.apiKey).toEqual({ set: true, masked: "••••WXYZ" });

    const view = await (await fetch(`${base}/settings`)).text();
    expect(view).not.toContain("sk-test-secret");
  });

  it("rejects unknown fields and non-http base URLs", async () => {
    await start();
    expect((await send("PUT", `${base}/settings/llm`, { apiKey: "x", secret: "y" })).status).toBe(400);
    expect((await send("PUT", `${base}/settings/llm`, { baseUrl: "file:///etc/passwd" })).status).toBe(400);
    expect((await send("PUT", `${base}/settings/networks/myspace`, {})).status).toBe(404);
  });

  it("validates token expiry dates and reports networks that expire soon", async () => {
    await start();
    const bad = await send("PUT", `${base}/settings/networks/instagram`, { accessToken: "ig-token-1234", tokenExpiresAt: "pronto" });
    expect(bad.status).toBe(400);
    expect((await json(bad)).error).toContain("Vence el token");

    const soon = new Date(Date.now() + 3 * 86_400_000 + 3_600_000).toISOString().slice(0, 10);
    const view = await json(send("PUT", `${base}/settings/networks/instagram`, { accessToken: "ig-token-1234", tokenExpiresAt: soon }));
    expect(view.tokens).toEqual([expect.objectContaining({ network: "instagram", state: "expiring" })]);
  });

  it("tests the LLM connection with the stored key", async () => {
    await start();
    await send("PUT", `${base}/settings/llm`, { provider: "openai", baseUrl: "https://llm.test/v1", model: "model-b", apiKey: "sk-123456789" });
    const result = await json(send("POST", `${base}/settings/llm/test`, {}));
    expect(result).toMatchObject({ ok: true, models: ["model-a", "model-b"], modelFound: true });
    const headers = external[0]?.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer sk-123456789");
  });

  it("connects LinkedIn with OAuth and uses the stored token for publishing", async () => {
    await start();
    expect((await send("POST", `${base}/oauth/linkedin/start`, {})).status).toBe(400);

    await send("PUT", `${base}/settings/networks/linkedin`, { clientId: "cid", clientSecret: "csecret-123456" });
    const { url } = await json(send("POST", `${base}/oauth/linkedin/start`, {}));
    const authorize = new URL(url);
    expect(authorize.origin + authorize.pathname).toBe("https://li.test/auth");
    expect(authorize.searchParams.get("redirect_uri")).toBe("http://localhost:8090/api/oauth/linkedin/callback");
    const state = authorize.searchParams.get("state")!;

    const bad = await fetch(`${base}/oauth/linkedin/callback?code=x&state=forged`, { redirect: "manual" });
    expect(bad.headers.get("location")).toContain("linkedin=estado-invalido");

    const ok = await fetch(`${base}/oauth/linkedin/callback?code=thecode&state=${state}`, { redirect: "manual" });
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).toBe("http://localhost:8090/#/ajustes/conexiones?linkedin=ok");

    const reused = await fetch(`${base}/oauth/linkedin/callback?code=thecode&state=${state}`, { redirect: "manual" });
    expect(reused.headers.get("location")).toContain("linkedin=estado-invalido");

    const view = await json(fetch(`${base}/settings`));
    expect(view.credentials.networks.linkedin.accessToken.set).toBe(true);
    expect(view.credentials.networks.linkedin.authorUrn.value).toBe("urn:li:person:abc123");
    expect(JSON.stringify(view)).not.toContain("AQV-new-access-token");
    expect(JSON.stringify(view)).not.toContain("AQX-refresh-token");
    // Guarda cuándo vence cada token; con refresh token, cuenta el del refresh (un año).
    expect(view.credentials.networks.linkedin.tokenExpiresAt.value).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(view.tokens).toEqual([expect.objectContaining({ network: "linkedin", state: "ok" })]);
    expect(view.tokens[0].daysLeft).toBeGreaterThan(360);

    const config = await json(fetch(`${base}/config`));
    expect(config.publishingEnabled).toBe(true);
  });

  it("protects settings with the dashboard token but lets the OAuth callback through", async () => {
    await start("tok");
    expect((await fetch(`${base}/settings`)).status).toBe(401);
    const cb = await fetch(`${base}/oauth/linkedin/callback?state=nope`, { redirect: "manual" });
    expect(cb.status).toBe(302);
  });
});
