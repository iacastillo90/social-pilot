import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCredentialsStore } from "@social-pilot/core";

import { testLlmConnection } from "../src/index.js";

describe("testLlmConnection", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "llm-connection-test-"));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("lists models with the stored bearer key", async () => {
    const credentials = createCredentialsStore(dir, "test-key");
    await credentials.updateLlm({ provider: "openai", baseUrl: "https://llm.test/v1", model: "model-b", apiKey: "sk-test-123" });

    const seen: { url: string; headers: unknown }[] = [];
    const result = await testLlmConnection({
      credentials,
      fetchFn: (async (url: string, init: RequestInit) => {
        seen.push({ url, headers: init.headers });
        return new Response(JSON.stringify({ data: [{ id: "model-a" }, { id: "model-b" }] }), { status: 200 });
      }) as unknown as typeof fetch,
    });

    expect(result).toEqual({ ok: true, models: ["model-a", "model-b"], modelFound: true });
    expect(seen[0]!.url).toBe("https://llm.test/v1/models");
    expect((seen[0]!.headers as Record<string, string>).Authorization).toBe("Bearer sk-test-123");
  });

  it("requires the unified key for FreeLLMAPI", async () => {
    const credentials = createCredentialsStore(dir, "test-key");
    await credentials.updateLlm({ provider: "freellmapi", model: "auto" });

    await expect(
      testLlmConnection({ credentials, fetchFn: (async () => new Response("{}")) as unknown as typeof fetch }),
    ).rejects.toThrow(/API key/);
  });

  it("uses LLM_BASE_URL for FreeLLMAPI only", async () => {
    vi.stubEnv("LLM_BASE_URL", "http://freellmapi:3001/v1");
    const credentials = createCredentialsStore(dir, "test-key");

    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    await credentials.updateLlm({ provider: "freellmapi", model: "auto", apiKey: "fla-test" });
    await testLlmConnection({ credentials, fetchFn });

    await credentials.updateLlm({ provider: "openai", model: "gpt-test", apiKey: "sk-test" });
    await testLlmConnection({ credentials, fetchFn });

    expect(urls).toEqual(["http://freellmapi:3001/v1/models", "https://api.openai.com/v1/models"]);
  });
});
