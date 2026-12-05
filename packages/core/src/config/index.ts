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
  storageDir: path.join(os.homedir(), ".social-pilot"),
  actionTtlMinutes: 30,
  quota: {
    publish_post: 5,
    message_reply: 20,
    profile_update: 5,
  },
};

export function loadConfig(overrides: AppConfigOverrides = {}): AppConfig {
  const { quota, ...rest } = overrides;
  const envStorageDir = process.env.SOCIAL_PILOT_STORAGE_DIR;
  const storageDir = envStorageDir ?? DEFAULT_CONFIG.storageDir;
  return {
    ...DEFAULT_CONFIG,
    storageDir,
    ...rest,
    quota: { ...DEFAULT_CONFIG.quota, ...quota },
  };
}
