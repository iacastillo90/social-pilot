#!/usr/bin/env node
import { createApprovalsStore, createAuditLog, NotImplementedError } from "../packages/core/src/index.js";

const USAGE = `Usage: corepack pnpm run approve <command> [actionId]

Commands:
  list                 List pending actions
  show <actionId>      Show one action and its payload
  approve <actionId>   Approve a pending action
  reject <actionId>    Reject a pending action

Only a human runs this command. The MCP server never approves actions.`;

const currentUser = () => process.env.USER ?? process.env.USERNAME ?? "unknown";

async function main(): Promise<void> {
  const [command, actionId] = process.argv.slice(2);

  if (!command || command === "help" || command === "--help") {
    console.log(USAGE);
    process.exitCode = command ? 0 : 2;
    return;
  }

  const store = createApprovalsStore();

  switch (command) {
    case "list": {
      console.log(JSON.stringify(await store.list(), null, 2));
      return;
    }
    case "show": {
      if (!actionId) {
        console.error(`Missing actionId for "show".`);
        process.exitCode = 2;
        return;
      }
      const action = await store.get(actionId);
      if (!action) {
        console.error(`Action not found: ${actionId}`);
        process.exitCode = 1;
        return;
      }
      console.log(JSON.stringify(action, null, 2));
      return;
    }
    case "approve":
    case "reject": {
      if (!actionId) {
        console.error(`Missing actionId for "${command}".`);
        process.exitCode = 2;
        return;
      }
      const audit = createAuditLog();
      const action =
        command === "approve"
          ? await store.approve(actionId)
          : await store.reject(actionId);
      
      await audit.append({
        timestamp: new Date().toISOString(),
        actionId: action.id,
        actionType: action.type,
        outcome: action.status as "approved" | "rejected",
        detail: `User ${currentUser()} ${command}`,
      });
      
      console.log(JSON.stringify(action, null, 2));
      return;
    }
    default: {
      console.error(`Unknown command "${command}".`);
      console.log(USAGE);
      process.exitCode = 2;
    }
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof NotImplementedError) {
    console.error(`Not available yet: ${error.message}`);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
}
