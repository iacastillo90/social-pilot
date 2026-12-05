import fs from "node:fs/promises";
import path from "node:path";

import { loadConfig } from "../config/index.js";
import type { QuotaAction } from "../types.js";

export type QuotaStatus = {
  date: string;
  timezone: string;
  limits: Record<QuotaAction, number>;
  used: Record<QuotaAction, number>;
  remaining: Record<QuotaAction, number>;
};

type QuotaData = {
  date: string;
  used: Record<QuotaAction, number>;
};

export interface QuotaStore {
  check(action: QuotaAction): Promise<boolean>;
  consume(action: QuotaAction): Promise<void>;
  status(): Promise<QuotaStatus>;
}

export class FileQuotaStore implements QuotaStore {
  private readonly storageDir: string;
  private readonly limits: Record<QuotaAction, number>;
  private data: QuotaData | null = null;

  constructor(storageDir: string, limits: Record<QuotaAction, number>) {
    this.storageDir = storageDir;
    this.limits = limits;
  }

  private getCurrentDate(timezone: string): string {
    const now = new Date();
    const options: Intl.DateTimeFormatOptions = { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" };
    const formatted = now.toLocaleDateString("en-CA", options);
    return formatted;
  }

  private async loadData(): Promise<QuotaData> {
    if (this.data !== null) {
      return this.data;
    }

    const config = loadConfig();
    const filePath = path.join(this.storageDir, "quota.json");
    const currentDate = this.getCurrentDate(config.timezone);

    try {
      const data = await fs.readFile(filePath, "utf-8");
      const parsed: QuotaData = JSON.parse(data);

      if (parsed.date !== currentDate) {
        this.data = {
          date: currentDate,
          used: {
            publish_post: 0,
            message_reply: 0,
            profile_update: 0,
          },
        };
      } else {
        this.data = parsed;
      }
    } catch {
      this.data = {
        date: currentDate,
        used: {
          publish_post: 0,
          message_reply: 0,
          profile_update: 0,
        },
      };
    }

    return this.data;
  }

  private async saveData(): Promise<void> {
    const filePath = path.join(this.storageDir, "quota.json");
    const data = JSON.stringify(this.data, null, 2);
    const tempPath = `${filePath}.tmp`;
    await fs.mkdir(this.storageDir, { recursive: true });
    await fs.writeFile(tempPath, data, "utf-8");
    await fs.rename(tempPath, filePath);
  }

  async check(action: QuotaAction): Promise<boolean> {
    const data = await this.loadData();
    const limit = this.limits[action];
    const used = data.used[action] ?? 0;
    return used < limit;
  }

  async consume(action: QuotaAction): Promise<void> {
    const data = await this.loadData();
    const limit = this.limits[action];
    const currentUsed = data.used[action] ?? 0;

    if (currentUsed >= limit) {
      throw new Error(`Quota limit reached for ${action}: ${currentUsed}/${limit}`);
    }

    data.used[action] = currentUsed + 1;
    this.data = data;
    await this.saveData();
  }

  async status(): Promise<QuotaStatus> {
    const data = await this.loadData();
    const config = loadConfig();
    const limits = this.limits;
    const used = data.used;
    const remaining: Record<QuotaAction, number> = {
      publish_post: limits.publish_post - used.publish_post,
      message_reply: limits.message_reply - used.message_reply,
      profile_update: limits.profile_update - used.profile_update,
    };

    return {
      date: data.date,
      timezone: config.timezone,
      limits,
      used,
      remaining,
    };
  }
}

export function createQuotaStore(): QuotaStore {
  const config = loadConfig();
  return new FileQuotaStore(config.storageDir, config.quota);
}
