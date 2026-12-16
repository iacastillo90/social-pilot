import { describe, expect, it } from "vitest";

import { loadVoiceServerRuntimeConfig } from "../src/runtime.js";

describe("loadVoiceServerRuntimeConfig", () => {
  it("uses safe defaults for local development", () => {
    expect(loadVoiceServerRuntimeConfig({})).toEqual({
      port: 8790,
      host: "0.0.0.0",
      mcpHttpUrl: "http://127.0.0.1:8788/mcp",
    });
  });

  it("reads overrides from the environment", () => {
    expect(
      loadVoiceServerRuntimeConfig({
        VOICE_PORT: "9000",
        VOICE_HOST: "127.0.0.1",
        VOICE_AUTH_TOKEN: "secret",
        MCP_HTTP_URL: "http://mcp-http:8788/mcp",
        NODE_ENV: "production",
      }),
    ).toEqual({
      port: 9000,
      host: "127.0.0.1",
      authToken: "secret",
      mcpHttpUrl: "http://mcp-http:8788/mcp",
    });
  });

  it("requires the device token in production", () => {
    expect(() => loadVoiceServerRuntimeConfig({ NODE_ENV: "production" })).toThrow(/VOICE_AUTH_TOKEN/);
  });

  it("rejects invalid ports", () => {
    expect(() => loadVoiceServerRuntimeConfig({ VOICE_PORT: "0" })).toThrow(/VOICE_PORT/);
    expect(() => loadVoiceServerRuntimeConfig({ VOICE_PORT: "abc" })).toThrow(/VOICE_PORT/);
  });
});
