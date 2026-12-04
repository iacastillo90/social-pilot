import { NotImplementedError } from "../errors.js";
import type { QuotaAction } from "../types.js";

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

export function createQuotaStore(): QuotaStore {
  throw new NotImplementedError("QuotaStore");
}
