import os from "node:os";
import path from "node:path";

import { QUOTA_ACTIONS, type QuotaAction } from "../types.js";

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
  // 48 h: el humano revisa una vez al día, no cada media hora.
  actionTtlMinutes: 2880,
  quota: {
    publish_post: 5,
    message_reply: 20,
    profile_update: 5,
    facebook_post: 5,
    instagram_post: 3,
    tiktok_post: 2,
    telegram_post: 5,
    bluesky_post: 5,
    whatsapp_message: 20,
  },
};

const QUOTA_ENV: Record<QuotaAction, string> = {
  publish_post: "SOCIAL_PILOT_QUOTA_PUBLISH_POST",
  message_reply: "SOCIAL_PILOT_QUOTA_MESSAGE_REPLY",
  profile_update: "SOCIAL_PILOT_QUOTA_PROFILE_UPDATE",
  facebook_post: "SOCIAL_PILOT_QUOTA_FACEBOOK_POST",
  instagram_post: "SOCIAL_PILOT_QUOTA_INSTAGRAM_POST",
  tiktok_post: "SOCIAL_PILOT_QUOTA_TIKTOK_POST",
  telegram_post: "SOCIAL_PILOT_QUOTA_TELEGRAM_POST",
  bluesky_post: "SOCIAL_PILOT_QUOTA_BLUESKY_POST",
  whatsapp_message: "SOCIAL_PILOT_QUOTA_WHATSAPP_MESSAGE",
};

function envInt(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid ${name}: expected a non-negative integer`);
  }
  return value;
}

/**
 * Configuración efectiva: valores por defecto, luego variables de entorno
 * (SOCIAL_PILOT_*), luego overrides explícitos.
 */
export function loadConfig(overrides: AppConfigOverrides = {}): AppConfig {
  const { quota, ...rest } = overrides;

  const envQuota: Partial<Record<QuotaAction, number>> = {};
  for (const action of QUOTA_ACTIONS) {
    const value = envInt(QUOTA_ENV[action]);
    if (value !== undefined) {
      envQuota[action] = value;
    }
  }
  const envTtl = envInt("SOCIAL_PILOT_ACTION_TTL_MINUTES");
  const envTimezone = process.env.SOCIAL_PILOT_TIMEZONE;

  return {
    ...DEFAULT_CONFIG,
    storageDir: process.env.SOCIAL_PILOT_STORAGE_DIR ?? DEFAULT_CONFIG.storageDir,
    ...(envTimezone ? { timezone: envTimezone } : {}),
    ...(envTtl !== undefined ? { actionTtlMinutes: envTtl } : {}),
    ...rest,
    quota: { ...DEFAULT_CONFIG.quota, ...envQuota, ...quota },
  };
}
