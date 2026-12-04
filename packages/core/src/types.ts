export const QUOTA_ACTIONS = [
  "publish_post",
  "draft_message_reply",
  "draft_profile_update",
] as const;

export type QuotaAction = (typeof QUOTA_ACTIONS)[number];

export const ACTION_TYPES = ["publish_post", "message_reply", "profile_update"] as const;

export type ActionType = (typeof ACTION_TYPES)[number];

export type PendingActionStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "executed"
  | "expired";
