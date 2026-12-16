import path from "node:path";

import { DEFAULT_CONFIG, loadConfig } from "../config/index.js";
import { readJsonFile, withFileLock, writeJsonFile } from "../storage/index.js";
import { QUOTA_ACTIONS, type QuotaAction } from "../types.js";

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
  /** Devuelve una unidad consumida cuando la acción falló sin efecto. */
  release(action: QuotaAction): Promise<void>;
  status(): Promise<QuotaStatus>;
}

function emptyUsage(): Record<QuotaAction, number> {
  return Object.fromEntries(QUOTA_ACTIONS.map((a) => [a, 0])) as Record<QuotaAction, number>;
}

/** Fecha local YYYY-MM-DD en la zona horaria indicada. */
export function localDate(timezone: string, now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

export class FileQuotaStore implements QuotaStore {
  private readonly filePath: string;
  private readonly limits: Record<QuotaAction, number>;
  private readonly timezone: string | undefined;

  /** Los cupos que falten toman el valor por defecto (por ejemplo, de una red nueva). */
  constructor(storageDir: string, limits: Partial<Record<QuotaAction, number>>, timezone?: string) {
    this.filePath = path.join(storageDir, "quota.json");
    this.limits = { ...DEFAULT_CONFIG.quota, ...limits };
    this.timezone = timezone;
  }

  private tz(): string {
    return this.timezone ?? loadConfig().timezone;
  }

  private async loadData(): Promise<QuotaData> {
    const currentDate = localDate(this.tz());
    const parsed = await readJsonFile<QuotaData | null>(this.filePath, null);
    if (!parsed || parsed.date !== currentDate) {
      return { date: currentDate, used: emptyUsage() };
    }
    return { date: parsed.date, used: { ...emptyUsage(), ...parsed.used } };
  }

  async check(action: QuotaAction): Promise<boolean> {
    const data = await this.loadData();
    return (data.used[action] ?? 0) < this.limits[action];
  }

  async consume(action: QuotaAction): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const data = await this.loadData();
      const limit = this.limits[action];
      const currentUsed = data.used[action] ?? 0;
      if (currentUsed >= limit) {
        throw new Error(`Quota limit reached for ${action}: ${currentUsed}/${limit}`);
      }
      data.used[action] = currentUsed + 1;
      await writeJsonFile(this.filePath, data);
    });
  }

  async release(action: QuotaAction): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const data = await this.loadData();
      data.used[action] = Math.max(0, (data.used[action] ?? 0) - 1);
      await writeJsonFile(this.filePath, data);
    });
  }

  async status(): Promise<QuotaStatus> {
    const data = await this.loadData();
    const remaining = Object.fromEntries(
      QUOTA_ACTIONS.map((a) => [a, Math.max(0, this.limits[a] - data.used[a])]),
    ) as Record<QuotaAction, number>;
    return {
      date: data.date,
      timezone: this.tz(),
      limits: { ...this.limits },
      used: data.used,
      remaining,
    };
  }
}

export function createQuotaStore(storageDir?: string): QuotaStore {
  const config = loadConfig();
  return new FileQuotaStore(storageDir ?? config.storageDir, config.quota, config.timezone);
}
