#!/usr/bin/env node
import { createApprovalsStore, NotImplementedError } from "../packages/core/src/index.js";

const USAGE = `Usage: corepack pnpm run approve <command> [actionId]

Commands:
  list                 List pending actions
  show <actionId>      Show one action and its payload
  approve <actionId>   Approve a pending action
  reject <actionId>    Reject a pending action

Only a human runs this command. The MCP server never approves actions.`;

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
    case "show":
    case "approve":
    case "reject": {
      if (!actionId) {
        console.error(`Missing actionId for "${command}".`);
        process.exitCode = 2;
        return;
      }
      const action =
        command === "show"
          ? await store.get(actionId)
          : command === "approve"
            ? await store.approve(actionId)
            : await store.reject(actionId);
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
