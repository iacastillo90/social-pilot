import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadSilero, loadVoiceServerRuntimeConfig, resolveVoiceServerSecrets } from "../src/runtime.js";

describe("loadSilero", () => {
  it("falls back to the energy detector, with a warning, when the model cannot be loaded", () => {
    const warn = vi.fn();
    expect(loadSilero("silero", { warn }, () => { throw new Error("ENOENT"); })).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("does not load the model when energy is chosen", () => {
    const load = vi.fn();
    expect(loadSilero("energy", { warn: vi.fn() }, load)).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });
});

describe("loadVoiceServerRuntimeConfig", () => {
  it("rejects a playback lead that does not fit in the device", () => {
    expect(() => loadVoiceServerRuntimeConfig({ VOICE_PLAYBACK_LEAD_MS: "12000" })).toThrow(/VOICE_PLAYBACK_LEAD_MS inválido/);
  });

  it("rejects an unknown voice detector", () => {
    expect(() => loadVoiceServerRuntimeConfig({ VOICE_VAD: "magic" })).toThrow(/VOICE_VAD inválido/);
  });

  it("uses safe defaults for local development", () => {
    expect(loadVoiceServerRuntimeConfig({})).toEqual({
      port: 8790,
      host: "0.0.0.0",
      mcpHttpUrl: "http://127.0.0.1:8788/mcp",
      allowedOrigins: [],
      sttChunkMs: 2000,
      playbackLeadMs: 400,
      vad: "silero",
      announceIntervalMs: 15000,
      maxSessions: 16,
      maxConcurrentTranscriptions: 2,
    });
  });

  it("reads overrides from the environment", () => {
    expect(
      loadVoiceServerRuntimeConfig({
        VOICE_PORT: "9000",
        VOICE_HOST: "127.0.0.1",
        MCP_HTTP_URL: "http://mcp-http:8788/mcp",
        VOICE_ALLOWED_ORIGINS: "http://localhost:8090, https://panel.example.com",
        VOICE_STT_CHUNK_MS: "0",
        VOICE_PLAYBACK_LEAD_MS: "250",
        VOICE_VAD: "Energy",
        VOICE_MAX_SESSIONS: "4",
        VOICE_STT_CONCURRENCY: "1",
      }),
    ).toEqual({
      port: 9000,
      host: "127.0.0.1",
      mcpHttpUrl: "http://mcp-http:8788/mcp",
      allowedOrigins: ["http://localhost:8090", "https://panel.example.com"],
      sttChunkMs: 0,
      playbackLeadMs: 250,
      vad: "energy",
      announceIntervalMs: 15000,
      maxSessions: 4,
      maxConcurrentTranscriptions: 1,
    });
  });

  it("rejects invalid ports", () => {
    expect(() => loadVoiceServerRuntimeConfig({ VOICE_PORT: "0" })).toThrow(/VOICE_PORT/);
    expect(() => loadVoiceServerRuntimeConfig({ VOICE_PORT: "abc" })).toThrow(/VOICE_PORT/);
    expect(() => loadVoiceServerRuntimeConfig({ VOICE_STT_CHUNK_MS: "-5" })).toThrow(/VOICE_STT_CHUNK_MS/);
    expect(() => loadVoiceServerRuntimeConfig({ VOICE_PLAYBACK_LEAD_MS: "mucho" })).toThrow(/VOICE_PLAYBACK_LEAD_MS/);
    expect(() => loadVoiceServerRuntimeConfig({ VOICE_MAX_SESSIONS: "0" })).toThrow(/VOICE_MAX_SESSIONS/);
    expect(() => loadVoiceServerRuntimeConfig({ VOICE_STT_CONCURRENCY: "1.5" })).toThrow(/VOICE_STT_CONCURRENCY/);
  });
});

describe("resolveVoiceServerSecrets", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "voice-secrets-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("generates the device token and shares the MCP token file with mcp-http", async () => {
    const secrets = await resolveVoiceServerSecrets({ NODE_ENV: "production" }, dir);

    expect(secrets.authToken).toBeTruthy();
    expect(secrets.mcpAuthToken).toBeTruthy();
    expect((await fs.readFile(path.join(dir, "voice.token"), "utf-8")).trim()).toBe(secrets.authToken);
    expect((await fs.readFile(path.join(dir, "mcp-http.token"), "utf-8")).trim()).toBe(secrets.mcpAuthToken);
    expect(secrets.description).not.toContain(secrets.authToken!);
  });

  it("prefers environment tokens", async () => {
    const secrets = await resolveVoiceServerSecrets(
      { VOICE_AUTH_TOKEN: "device-token-0123456789", MCP_HTTP_TOKEN: "mcp-token-0123456789" },
      dir,
    );
    expect(secrets.authToken).toBe("device-token-0123456789");
    expect(secrets.mcpAuthToken).toBe("mcp-token-0123456789");
    await expect(fs.readdir(dir)).resolves.toEqual([]);
  });

  it("only turns auth off explicitly and never in production", async () => {
    const dev = await resolveVoiceServerSecrets({ VOICE_AUTH: "off", MCP_HTTP_AUTH: "off" }, dir);
    expect(dev.authToken).toBeUndefined();
    expect(dev.mcpAuthToken).toBeUndefined();

    await expect(resolveVoiceServerSecrets({ VOICE_AUTH: "off", NODE_ENV: "production" }, dir)).rejects.toThrow(
      /VOICE_AUTH=off/,
    );
  });
});
