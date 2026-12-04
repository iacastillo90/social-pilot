import { describe, expect, it } from "vitest";

import { DEFAULT_CONFIG, loadConfig } from "@linkedin-assistant/core";

describe("config smoke", () => {
  it("loads the default config and merges quota overrides", () => {
    const current = loadConfig();
    expect(current.timezone).toBe(DEFAULT_CONFIG.timezone);
    expect(current.storageDir.endsWith(".linkedin-assistant")).toBe(true);

    const overridden = loadConfig({ quota: { publish_post: 1 } });
    expect(overridden.quota.publish_post).toBe(1);
    expect(overridden.quota.draft_message_reply).toBe(
      DEFAULT_CONFIG.quota.draft_message_reply,
    );
  });
});
