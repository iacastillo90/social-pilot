import os from "node:os";
import path from "node:path";

import type { QuotaAction } from "../types.js";

export type AppConfig = {
  timezone: string;
  storageDir: string;
  actionTtlMinutes: number;
  quota: Record<QuotaAction, number>;
};

export type AppConfigOverrides = Partial<Omit<AppConfig, "quota">> & {
  quota?: Partial<Record<QuotaAction, number>>;
};

export const DEFAULT_CONFIG: AppConfig = {
  timezone: "America/Santiago",
  storageDir: path.join(os.homedir(), ".linkedin-assistant"),
  actionTtlMinutes: 30,
  quota: {
    publish_post: 5,
    draft_message_reply: 20,
    draft_profile_update: 5,
  },
};

export function loadConfig(overrides: AppConfigOverrides = {}): AppConfig {
  const { quota, ...rest } = overrides;
  return {
    ...DEFAULT_CONFIG,
    ...rest,
    quota: { ...DEFAULT_CONFIG.quota, ...quota },
  };
}
