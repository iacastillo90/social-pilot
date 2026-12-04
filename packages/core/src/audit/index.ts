import { NotImplementedError } from "../errors.js";
import type { ActionType } from "../types.js";

export type AuditOutcome =
  | "pending"
  | "approved"
  | "rejected"
  | "executed"
  | "blocked_quota"
  | "expired"
  | "error";

export type AuditEvent = {
  timestamp: string;
  actionId: string;
  actionType: ActionType;
  outcome: AuditOutcome;
  detail?: string;
};

export interface AuditLog {
  append(event: AuditEvent): Promise<void>;
  readAll(): Promise<AuditEvent[]>;
}

export function createAuditLog(): AuditLog {
  throw new NotImplementedError("AuditLog");
}
