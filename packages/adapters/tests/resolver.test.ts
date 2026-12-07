import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createPublisherResolver, OfficialApiAdapterImpl } from "@social-pilot/adapters";
import { createCredentialsStore } from "@social-pilot/core";

describe("createPublisherResolver", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "resolver-test-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("returns nothing without stored token or env token", async () => {
    const resolve = createPublisherResolver(createCredentialsStore(dir, undefined), {});
    expect(await resolve()).toBeUndefined();
  });

  it("falls back to the environment token", async () => {
    const resolve = createPublisherResolver(createCredentialsStore(dir, undefined), { LINKEDIN_ACCESS_TOKEN: "env-token" });
    expect(await resolve()).toBeInstanceOf(OfficialApiAdapterImpl);
  });

  it("prefers the stored token over the environment", async () => {
    const store = createCredentialsStore(dir, undefined);
    await store.updateNetwork("linkedin", { accessToken: "stored-token", authorUrn: "urn:li:person:x" });
    const resolve = createPublisherResolver(store, { LINKEDIN_ACCESS_TOKEN: "env-token" });
    const adapter = await resolve();
    expect(adapter).toBeInstanceOf(OfficialApiAdapterImpl);
    expect((adapter as unknown as { accessToken: string }).accessToken).toBe("stored-token");
  });
});
