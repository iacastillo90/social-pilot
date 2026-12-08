import {
  linkedinDraftMessageReplyInputSchema,
  linkedinDraftMessageReplyOutputSchema,
  linkedinDraftPostInputSchema,
  linkedinDraftPostOutputSchema,
  linkedinDraftProfileUpdateInputSchema,
  linkedinDraftProfileUpdateOutputSchema,
  linkedinExecuteApprovedInputSchema,
  linkedinExecuteApprovedOutputSchema,
  linkedinGetPersonaInputSchema,
  linkedinGetPersonaOutputSchema,
  linkedinGetQuotaStatusInputSchema,
  linkedinGetQuotaStatusOutputSchema,
  linkedinListPendingActionsInputSchema,
  linkedinListPendingActionsOutputSchema,
} from "@social-pilot/core";

export const TOOL_CONTRACTS = {
  linkedin_get_quota_status: {
    input: linkedinGetQuotaStatusInputSchema,
    output: linkedinGetQuotaStatusOutputSchema,
  },
  linkedin_get_persona: {
    input: linkedinGetPersonaInputSchema,
    output: linkedinGetPersonaOutputSchema,
  },
  linkedin_draft_post: {
    input: linkedinDraftPostInputSchema,
    output: linkedinDraftPostOutputSchema,
  },
  linkedin_draft_message_reply: {
    input: linkedinDraftMessageReplyInputSchema,
    output: linkedinDraftMessageReplyOutputSchema,
  },
  linkedin_draft_profile_update: {
    input: linkedinDraftProfileUpdateInputSchema,
    output: linkedinDraftProfileUpdateOutputSchema,
  },
  linkedin_list_pending_actions: {
    input: linkedinListPendingActionsInputSchema,
    output: linkedinListPendingActionsOutputSchema,
  },
  linkedin_execute_approved: {
    input: linkedinExecuteApprovedInputSchema,
    output: linkedinExecuteApprovedOutputSchema,
  },
} as const;

export type ToolContractName = keyof typeof TOOL_CONTRACTS;
