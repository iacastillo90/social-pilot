import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { checkSecretKey, createCredentialsStore, maskSecret } from "@social-pilot/core";

describe("CredentialsStore", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "credentials-test-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("encrypts secrets at rest and never writes them in plain text", async () => {
    const store = createCredentialsStore(dir, undefined);
    await store.updateLlm({ provider: "openai", apiKey: "sk-super-secret-1234" });
    await store.updateNetwork("linkedin", { clientId: "client-abc", clientSecret: "shh-secret-9999" });

    const raw = await fs.readFile(path.join(dir, "credentials.enc.json"), "utf-8");
    expect(raw).not.toContain("sk-super-secret");
    expect(raw).not.toContain("shh-secret");
    expect(raw).not.toContain("client-abc");

    const data = await createCredentialsStore(dir, undefined).read();
    expect(data.llm.apiKey).toBe("sk-super-secret-1234");
    expect(data.networks.linkedin?.clientSecret).toBe("shh-secret-9999");
  });

  it("masks secret fields and shows plain ones", async () => {
    const store = createCredentialsStore(dir, undefined);
    const masked = await store.updateNetwork("linkedin", { clientId: "client-abc", accessToken: "AQV-token-abcd" });

    expect(masked.networks.linkedin?.clientId).toEqual({ set: true, value: "client-abc" });
    expect(masked.networks.linkedin?.accessToken).toEqual({ set: true, masked: "••••abcd" });
    expect(masked.networks.linkedin?.clientSecret).toEqual({ set: false });
    expect(JSON.stringify(masked)).not.toContain("AQV-token");
    expect(maskSecret("short")).toBe("••••");
  });

  it("keeps omitted fields, deletes null or empty ones, and rejects unknown fields", async () => {
    const store = createCredentialsStore(dir, undefined);
    await store.updateLlm({ provider: "openai", model: "gpt-x", apiKey: "sk-1234567890" });
    await store.updateLlm({ model: "gpt-y" });
    expect((await store.read()).llm).toEqual({ provider: "openai", model: "gpt-y", apiKey: "sk-1234567890" });

    await store.updateLlm({ apiKey: null, model: "" });
    expect((await store.read()).llm).toEqual({ provider: "openai" });

    await expect(store.updateLlm({ password: "x" })).rejects.toThrow("Unknown credential field");
  });

  it("uses SOCIAL_PILOT_SECRET_KEY when set and fails clearly with a different key", async () => {
    await createCredentialsStore(dir, "my passphrase").updateLlm({ apiKey: "sk-abcdefgh1234" });
    await expect(fs.stat(path.join(dir, "secret.key"))).rejects.toThrow();

    expect((await createCredentialsStore(dir, "my passphrase").read()).llm.apiKey).toBe("sk-abcdefgh1234");
    await expect(createCredentialsStore(dir, "other").read()).rejects.toThrow("encryption key changed");
  });

  it("creates the generated key file with owner-only permissions", async () => {
    await createCredentialsStore(dir, undefined).updateLlm({ model: "m" });
    const stat = await fs.stat(path.join(dir, "secret.key"));
    expect(stat.mode & 0o077).toBe(0);
  });
});

describe("checkSecretKey", () => {
  it("accepts no key (secret.key is used) and a long key", () => {
    expect(checkSecretKey(undefined, "production")).toBeUndefined();
    expect(checkSecretKey("", "production")).toBeUndefined();
    expect(checkSecretKey("x".repeat(32), "production")).toBeUndefined();
  });

  it("rejects a short key in production and only warns elsewhere", () => {
    expect(() => checkSecretKey("short", "production")).toThrow(/at least 32 characters/);
    expect(checkSecretKey("short", "development")).toMatch(/at least 32 characters/);
  });
});
