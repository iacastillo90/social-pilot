export const QUOTA_ACTIONS = [
  "publish_post",
  "message_reply",
  "profile_update",
] as const;

export type QuotaAction = (typeof QUOTA_ACTIONS)[number];

export const ACTION_TYPES = ["publish_post", "message_reply", "profile_update"] as const;

export type ActionType = (typeof ACTION_TYPES)[number];

export const PENDING_ACTION_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "executing",
  "executed",
  "failed",
  "expired",
] as const;

export type PendingActionStatus = (typeof PENDING_ACTION_STATUSES)[number];
