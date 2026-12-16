import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCredentialsStore } from "@social-pilot/core";

import { loadVoiceConfig, resolveVoiceLlmConfig } from "../src/config.js";

describe("resolveVoiceLlmConfig", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "voice-config-test-"));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("uses the assistant from Ajustes and maps FreeLLMAPI to the OpenAI protocol", async () => {
    vi.stubEnv("LLM_BASE_URL", "http://freellmapi:3001/v1");
    const credentials = createCredentialsStore(dir, "test-key");
    await credentials.updateLlm({ provider: "freellmapi", model: "auto", apiKey: "fla-test" });

    const llm = await resolveVoiceLlmConfig(credentials, loadVoiceConfig().llm);

    expect(llm).toMatchObject({
      provider: "openai",
      baseUrl: "http://freellmapi:3001/v1",
      model: "auto",
      apiKey: "fla-test",
      keyRequired: true,
    });
  });

  it("keeps the Anthropic protocol for Anthropic", async () => {
    const credentials = createCredentialsStore(dir, "test-key");
    await credentials.updateLlm({ provider: "anthropic", model: "claude-test", apiKey: "sk-ant-test" });

    const llm = await resolveVoiceLlmConfig(credentials, loadVoiceConfig().llm);

    expect(llm).toMatchObject({
      provider: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-test",
      auth: "anthropic",
      keyRequired: true,
    });
  });

  it("falls back to the local default when nothing is configured", async () => {
    const credentials = createCredentialsStore(dir, "test-key");
    const fallback = loadVoiceConfig().llm;

    await expect(resolveVoiceLlmConfig(credentials, fallback)).resolves.toEqual(fallback);
  });
});
