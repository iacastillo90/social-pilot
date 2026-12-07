import { describe, expect, it } from "vitest";

import { DEFAULT_CONFIG, loadConfig } from "@social-pilot/core";

describe("config smoke", () => {
  it("loads the default config and merges quota overrides", () => {
    const current = loadConfig();
    expect(current.timezone).toBe(DEFAULT_CONFIG.timezone);
    expect(current.storageDir.endsWith(".social-pilot")).toBe(true);

    const overridden = loadConfig({ quota: { publish_post: 1 } });
    expect(overridden.quota.publish_post).toBe(1);
    expect(overridden.quota.message_reply).toBe(DEFAULT_CONFIG.quota.message_reply);
  });

  it("gives a human 48 hours to review by default", () => {
    expect(DEFAULT_CONFIG.actionTtlMinutes).toBe(48 * 60);
  });
});
