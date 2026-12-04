import fs from "node:fs";
import path from "node:path";
import { loadConfig, type AppConfig } from "../config/index.js";
import type { QuotaAction } from "../types.js";
import { QUOTA_ACTIONS } from "../types.js";

export type QuotaStatus = {
  date: string;
  timezone: string;
  limits: Record<QuotaAction, number>;
  used: Record<QuotaAction, number>;
  remaining: Record<QuotaAction, number>;
};

export interface QuotaStore {
  check(action: QuotaAction): Promise<boolean>;
  consume(action: QuotaAction): Promise<void>;
  status(): Promise<QuotaStatus>;
}

type StoredQuotaData = {
  date: string; // YYYY-MM-DD in configured timezone
  used: Record<QuotaAction, number>;
};

/**
 * Clock function that returns current Date or injected Date.
 */
export type Clock = () => Date;

export type QuotaStoreOptions = {
  config?: AppConfig;
  clock?: Clock;
};

class FileQuotaStore implements QuotaStore {
  private config: AppConfig;
  private clock: Clock;
  private filePath: string;

  constructor(options: QuotaStoreOptions = {}) {
    this.config = options.config ? loadConfig(options.config) : loadConfig();
    this.clock = options.clock || (() => new Date());
    this.filePath = path.join(this.config.storageDir, "quota.json");
  }

  private getLocalCurrentDate(): string {
    const now = this.clock();
    // Format date in timezone using Intl.DateTimeFormat
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: this.config.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    // en-CA outputs YYYY-MM-DD format
    return formatter.format(now);
  }

  private readData(): StoredQuotaData {
    const currentDate = this.getLocalCurrentDate();
    const emptyUsed: Record<QuotaAction, number> = {
      publish_post: 0,
      draft_message_reply: 0,
      draft_profile_update: 0,
    };

    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, "utf8");
        const parsed = JSON.parse(raw) as StoredQuotaData;
        if (parsed && typeof parsed.date === "string" && parsed.date === currentDate && parsed.used) {
          const used: Record<QuotaAction, number> = { ...emptyUsed };
          for (const action of QUOTA_ACTIONS) {
            if (typeof parsed.used[action] === "number") {
              used[action] = parsed.used[action];
            }
          }
          return { date: currentDate, used };
        }
      }
    } catch {
      // If file is corrupted or unreadable, fall back to reset/fresh data for today
    }

    return {
      date: currentDate,
      used: emptyUsed,
    };
  }

  private writeData(data: StoredQuotaData): void {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tempPath = `${this.filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tempPath, this.filePath);
  }

  async check(action: QuotaAction): Promise<boolean> {
    const data = this.readData();
    const limit = this.config.quota[action] ?? 0;
    const used = data.used[action] ?? 0;
    return used < limit;
  }

  async consume(action: QuotaAction): Promise<void> {
    // consume solo se llama cuando una ejecución tuvo éxito
    const data = this.readData();
    const limit = this.config.quota[action] ?? 0;
    const used = data.used[action] ?? 0;
    if (used >= limit) {
      throw new Error(`Quota exceeded for action: ${action}`);
    }
    data.used[action] = used + 1;
    this.writeData(data);
  }

  async status(): Promise<QuotaStatus> {
    const data = this.readData();
    const limits: Record<QuotaAction, number> = { ...this.config.quota };
    const used: Record<QuotaAction, number> = { ...data.used };
    const remaining: Record<QuotaAction, number> = {
      publish_post: Math.max(0, limits.publish_post - used.publish_post),
      draft_message_reply: Math.max(0, limits.draft_message_reply - used.draft_message_reply),
      draft_profile_update: Math.max(0, limits.draft_profile_update - used.draft_profile_update),
    };

    return {
      date: data.date,
      timezone: this.config.timezone,
      limits,
      used,
      remaining,
    };
  }
}

export function createQuotaStore(options: QuotaStoreOptions = {}): QuotaStore {
  return new FileQuotaStore(options);
}
