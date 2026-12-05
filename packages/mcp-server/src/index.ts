import crypto from "node:crypto";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import {
  createApprovalsStore,
  createAuditLog,
  loadConfig,
} from "@social-pilot/core";

import { TOOL_CONTRACTS } from "./tools/contracts.js";

export { TOOL_CONTRACTS, type ToolContractName } from "./tools/contracts.js";

export const MCP_SERVER_NAME = "linkedin-assistant";

export interface Adapter {
  publishPost(input: { text: string; visibility: "PUBLIC" | "CONNECTIONS" }): Promise<{ postUrn: string }>;
}

type ServerDependencies = {
  approvalsStore: ReturnType<typeof createApprovalsStore>;
  auditLog: ReturnType<typeof createAuditLog>;
  adapter?: Adapter | undefined;
};

type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export interface ToolHandlers {
  linkedin_get_quota_status: (args?: unknown) => Promise<ToolResult>;
  linkedin_draft_post: (args: unknown) => Promise<ToolResult>;
  linkedin_draft_message_reply: (args: unknown) => Promise<ToolResult>;
  linkedin_draft_profile_update: (args: unknown) => Promise<ToolResult>;
  linkedin_list_pending_actions: (args: unknown) => Promise<ToolResult>;
  linkedin_execute_approved: (args: unknown) => Promise<ToolResult>;
}

export function createToolHandlers(deps: ServerDependencies): ToolHandlers {
  const approvalsStore = deps.approvalsStore;
  const auditLog = deps.auditLog;
  const adapter = deps.adapter;

  return {
    linkedin_get_quota_status: async (): Promise<ToolResult> => {
      const config = loadConfig();
      const now = new Date();
      const dateStr = now.toISOString().split("T")[0];

      const used: Record<"publish_post" | "message_reply" | "profile_update", number> = {
        publish_post: 0,
        message_reply: 0,
        profile_update: 0,
      };

      const remaining: Record<"publish_post" | "message_reply" | "profile_update", number> = {
        publish_post: config.quota.publish_post,
        message_reply: config.quota.message_reply,
        profile_update: config.quota.profile_update,
      };

      const actions = await approvalsStore.list("executed");
      const today = now.toISOString().split("T")[0];

      for (const action of actions) {
        const actionDate = new Date(action.createdAt).toISOString().split("T")[0];
        if (actionDate === today) {
          used[action.type] += 1;
          remaining[action.type] = Math.max(0, config.quota[action.type] - used[action.type]);
        }
      }

      const status = {
        date: dateStr,
        timezone: config.timezone,
        limits: { ...config.quota },
        used,
        remaining,
      };

      return {
        content: [{ type: "text", text: JSON.stringify(status, null, 2) }],
        structuredContent: status,
      };
    },

    linkedin_draft_post: async (args): Promise<ToolResult> => {
      const validated = TOOL_CONTRACTS.linkedin_draft_post.input.parse(args);

      if ("confirm" in validated) {
        throw new Error("confirm is not a valid parameter");
      }

      const now = new Date();

      const action = await approvalsStore.create({
        type: "publish_post",
        payload: validated,
      });

      await auditLog.append({
        timestamp: now.toISOString(),
        actionId: action.id,
        actionType: "publish_post",
        outcome: "pending",
      });

      const payload = {
        text: validated.text,
        visibility: validated.visibility,
      };
      const payloadHash = crypto
        .createHash("sha256")
        .update(JSON.stringify(payload))
        .digest("hex");

      const output = {
        actionId: action.id,
        preview: validated.text,
        payloadHash,
        expiresAt: action.expiresAt,
        status: "pending" as const,
      };

      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    },

    linkedin_draft_message_reply: async (args): Promise<ToolResult> => {
      const validated = TOOL_CONTRACTS.linkedin_draft_message_reply.input.parse(args);

      if ("confirm" in validated) {
        throw new Error("confirm is not a valid parameter");
      }

      let draft = validated.message;
      if (validated.tone === "warm") {
        draft = `Hi there,\n\n${validated.message}\n\nBest regards,`;
      } else if (validated.tone === "direct") {
        draft = validated.message;
      } else {
        draft = `Hello,\n\n${validated.message}`;
      }

      const output = {
        draft,
        note: "This is a draft. The human must apply it to LinkedIn manually.",
      };

      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    },

    linkedin_draft_profile_update: async (args): Promise<ToolResult> => {
      const validated = TOOL_CONTRACTS.linkedin_draft_profile_update.input.parse(args);

      if ("confirm" in validated) {
        throw new Error("confirm is not a valid parameter");
      }

      let draft = "";
      switch (validated.section) {
        case "headline":
          draft = validated.proposedText;
          break;
        case "about":
          draft = validated.proposedText;
          break;
        case "experience":
          draft = validated.proposedText;
          break;
      }

      if (validated.rationale) {
        draft += `\n\nRationale: ${validated.rationale}`;
      }

      const output = {
        draft,
        note: "This is a draft. The human must apply it to LinkedIn manually.",
      };

      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    },

    linkedin_list_pending_actions: async (args): Promise<ToolResult> => {
      const typedArgs = args as Record<string, unknown>;
      if ("confirm" in typedArgs) {
        throw new Error("confirm is not a valid parameter");
      }

      const allActions = await approvalsStore.list();

      const actions = typedArgs && "status" in typedArgs && typedArgs.status
        ? await approvalsStore.list(typedArgs.status as "pending" | "approved" | "rejected" | "executed" | "expired")
        : allActions;

      const result = actions.map((a) => ({
        actionId: a.id,
        type: a.type,
        status: a.status,
        createdAt: a.createdAt,
        expiresAt: a.expiresAt,
      }));

      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        structuredContent: { actions: result },
      };
    },

    linkedin_execute_approved: async (args): Promise<ToolResult> => {
      const validated = TOOL_CONTRACTS.linkedin_execute_approved.input.parse(args);

      if ("confirm" in validated) {
        throw new Error("confirm is not a valid parameter");
      }

      const action = await approvalsStore.get(validated.actionId);

      if (!action) {
        throw new Error(`Action not found: ${validated.actionId}`);
      }

      if (action.status === "pending") {
        throw new Error(
          'Cannot execute action: action is in "pending" status. Use \'approval\' flow first.',
        );
      }

      if (action.status !== "approved") {
        throw new Error(
          `Cannot execute action: action is in "${action.status}" status. Only "approved" actions can be executed.`,
        );
      }

      const now = new Date();
      if (new Date(action.expiresAt) < now) {
        throw new Error(`Cannot execute action: action has expired`);
      }

      if (!adapter) {
        throw new Error("No adapter configured for execution");
      }

      await approvalsStore.markExecuted(validated.actionId);

      await auditLog.append({
        timestamp: new Date().toISOString(),
        actionId: validated.actionId,
        actionType: action.type,
        outcome: "executed",
        detail: "Executed via MCP server",
      });

      if (action.type === "publish_post") {
        const postPayload = action.payload as { text: string; visibility: "PUBLIC" | "CONNECTIONS" };
        const result = await adapter.publishPost(postPayload);

        const output = {
          actionId: validated.actionId,
          status: "executed" as const,
          result,
        };

        return {
          content: [{ type: "text", text: JSON.stringify(output) }],
          structuredContent: output,
        };
      }

      const output = {
        actionId: validated.actionId,
        status: "executed" as const,
        result: { message: "Action executed (draft type - no adapter available)" },
      };

      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    },
  };
}

export function createMcpServer(deps?: ServerDependencies): Server {
  const approvalsStore =
    deps?.approvalsStore ?? createApprovalsStore();
  const auditLog = deps?.auditLog ?? createAuditLog();
  const adapter = deps?.adapter;

  const server = new McpServer(
    {
      name: MCP_SERVER_NAME,
      version: "0.0.0",
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  server.registerTool(
    "linkedin_get_quota_status",
    {
      description: "Get the current quota status for LinkedIn actions",
    },
    async (): Promise<ToolResult> => {
      const config = loadConfig();
      const now = new Date();
      const dateStr = now.toISOString().split("T")[0];

      const used: Record<"publish_post" | "message_reply" | "profile_update", number> = {
        publish_post: 0,
        message_reply: 0,
        profile_update: 0,
      };

      const remaining: Record<"publish_post" | "message_reply" | "profile_update", number> = {
        publish_post: config.quota.publish_post,
        message_reply: config.quota.message_reply,
        profile_update: config.quota.profile_update,
      };

      const actions = await approvalsStore.list("executed");
      const today = now.toISOString().split("T")[0];

      for (const action of actions) {
        const actionDate = new Date(action.createdAt).toISOString().split("T")[0];
        if (actionDate === today) {
          used[action.type] += 1;
          remaining[action.type] = Math.max(0, config.quota[action.type] - used[action.type]);
        }
      }

      const status = {
        date: dateStr,
        timezone: config.timezone,
        limits: { ...config.quota },
        used,
        remaining,
      };

      return {
        content: [{ type: "text", text: JSON.stringify(status, null, 2) }],
        structuredContent: status,
      };
    },
  );

  server.registerTool(
    "linkedin_draft_post",
    {
      description: "Draft a LinkedIn post (creates pending action, human must approve)",
      inputSchema: TOOL_CONTRACTS.linkedin_draft_post.input,
    },
    async (args): Promise<ToolResult> => {
      const validated = TOOL_CONTRACTS.linkedin_draft_post.input.parse(args);

      if ("confirm" in validated) {
        throw new Error("confirm is not a valid parameter");
      }

      const now = new Date();

      const action = await approvalsStore.create({
        type: "publish_post",
        payload: validated,
      });

      await auditLog.append({
        timestamp: now.toISOString(),
        actionId: action.id,
        actionType: "publish_post",
        outcome: "pending",
      });

      const payload = {
        text: validated.text,
        visibility: validated.visibility,
      };
      const payloadHash = crypto
        .createHash("sha256")
        .update(JSON.stringify(payload))
        .digest("hex");

      const output = {
        actionId: action.id,
        preview: validated.text,
        payloadHash,
        expiresAt: action.expiresAt,
        status: "pending" as const,
      };

      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    },
  );

  server.registerTool(
    "linkedin_draft_message_reply",
    {
      description: "Draft a message reply (returns draft text for human to apply)",
      inputSchema: TOOL_CONTRACTS.linkedin_draft_message_reply.input,
    },
    async (args): Promise<ToolResult> => {
      const validated = TOOL_CONTRACTS.linkedin_draft_message_reply.input.parse(args);

      if ("confirm" in validated) {
        throw new Error("confirm is not a valid parameter");
      }

      let draft = validated.message;
      if (validated.tone === "warm") {
        draft = `Hi there,\n\n${validated.message}\n\nBest regards,`;
      } else if (validated.tone === "direct") {
        draft = validated.message;
      } else {
        draft = `Hello,\n\n${validated.message}`;
      }

      const output = {
        draft,
        note: "This is a draft. The human must apply it to LinkedIn manually.",
      };

      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    },
  );

  server.registerTool(
    "linkedin_draft_profile_update",
    {
      description: "Draft a profile update (returns draft text for human to apply)",
      inputSchema: TOOL_CONTRACTS.linkedin_draft_profile_update.input,
    },
    async (args): Promise<ToolResult> => {
      const validated = TOOL_CONTRACTS.linkedin_draft_profile_update.input.parse(args);

      if ("confirm" in validated) {
        throw new Error("confirm is not a valid parameter");
      }

      let draft = "";
      switch (validated.section) {
        case "headline":
          draft = validated.proposedText;
          break;
        case "about":
          draft = validated.proposedText;
          break;
        case "experience":
          draft = validated.proposedText;
          break;
      }

      if (validated.rationale) {
        draft += `\n\nRationale: ${validated.rationale}`;
      }

      const output = {
        draft,
        note: "This is a draft. The human must apply it to LinkedIn manually.",
      };

      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    },
  );

  server.registerTool(
    "linkedin_list_pending_actions",
    {
      description: "List pending actions (human-readable output)",
      inputSchema: TOOL_CONTRACTS.linkedin_list_pending_actions.input,
    },
    async (args): Promise<ToolResult> => {
      if ("confirm" in args) {
        throw new Error("confirm is not a valid parameter");
      }

      const allActions = await approvalsStore.list();

      const actions = args && "status" in args && args.status
        ? await approvalsStore.list(args.status)
        : allActions;

      const result = actions.map((a) => ({
        actionId: a.id,
        type: a.type,
        status: a.status,
        createdAt: a.createdAt,
        expiresAt: a.expiresAt,
      }));

      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        structuredContent: { actions: result },
      };
    },
  );

  server.registerTool(
    "linkedin_execute_approved",
    {
      description: "Execute an approved action",
      inputSchema: TOOL_CONTRACTS.linkedin_execute_approved.input,
    },
    async (args): Promise<ToolResult> => {
      const validated = TOOL_CONTRACTS.linkedin_execute_approved.input.parse(args);

      if ("confirm" in validated) {
        throw new Error("confirm is not a valid parameter");
      }

      const action = await approvalsStore.get(validated.actionId);

      if (!action) {
        throw new Error(`Action not found: ${validated.actionId}`);
      }

      if (action.status === "pending") {
        throw new Error(
          'Cannot execute action: action is in "pending" status. Use \'approval\' flow first.',
        );
      }

      if (action.status !== "approved") {
        throw new Error(
          `Cannot execute action: action is in "${action.status}" status. Only "approved" actions can be executed.`,
        );
      }

      const now = new Date();
      if (new Date(action.expiresAt) < now) {
        throw new Error(`Cannot execute action: action has expired`);
      }

      if (!adapter) {
        throw new Error("No adapter configured for execution");
      }

      await approvalsStore.markExecuted(validated.actionId);

      await auditLog.append({
        timestamp: new Date().toISOString(),
        actionId: validated.actionId,
        actionType: action.type,
        outcome: "executed",
        detail: "Executed via MCP server",
      });

      if (action.type === "publish_post") {
        const postPayload = action.payload as { text: string; visibility: "PUBLIC" | "CONNECTIONS" };
        const result = await adapter.publishPost(postPayload);

        const output = {
          actionId: validated.actionId,
          status: "executed" as const,
          result,
        };

        return {
          content: [{ type: "text", text: JSON.stringify(output) }],
          structuredContent: output,
        };
      }

      const output = {
        actionId: validated.actionId,
        status: "executed" as const,
        result: { message: "Action executed (draft type - no adapter available)" },
      };

      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    },
  );

  return server;
}

export type Server = McpServer;

export async function startMcpServer(
  port?: number,
  deps?: ServerDependencies,
): Promise<Server> {
  const server = createMcpServer(deps);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return server;
}