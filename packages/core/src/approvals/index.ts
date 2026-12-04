import { NotImplementedError } from "../errors.js";
import type { ActionType, PendingActionStatus } from "../types.js";

export type PendingAction = {
  id: string;
  type: ActionType;
  payload: unknown;
  payloadHash: string;
  status: PendingActionStatus;
  createdAt: string;
  expiresAt: string;
};

export type CreatePendingActionInput = {
  type: ActionType;
  payload: unknown;
};

export interface ApprovalsStore {
  create(input: CreatePendingActionInput): Promise<PendingAction>;
  get(id: string): Promise<PendingAction | null>;
  list(status?: PendingActionStatus): Promise<PendingAction[]>;
  approve(id: string): Promise<PendingAction>;
  reject(id: string): Promise<PendingAction>;
  markExecuted(id: string): Promise<PendingAction>;
}

export function createApprovalsStore(): ApprovalsStore {
  throw new NotImplementedError("ApprovalsStore");
}
