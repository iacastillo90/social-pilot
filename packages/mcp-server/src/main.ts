#!/usr/bin/env node
/**
 * Entrypoint del servidor MCP por stdio. Uso:
 *   node packages/mcp-server/dist/main.js
 * Sin LINKEDIN_ACCESS_TOKEN el servidor arranca igual (borradores, cola, cupos),
 * pero linkedin_execute_approved devuelve un error visible.
 */
import { createPublisherFromEnv } from "@social-pilot/adapters";

import { startMcpServer } from "./index.js";
import { createApprovalsStore, createAuditLog, createDraftLog, createQuotaStore } from "@social-pilot/core";

const adapter = createPublisherFromEnv();

await startMcpServer({
  approvalsStore: createApprovalsStore(),
  auditLog: createAuditLog(),
  quotaStore: createQuotaStore(),
  draftLog: createDraftLog(),
  adapter,
});

// stdout es el canal MCP: los mensajes de diagnóstico van a stderr.
console.error(
  `[linkedin-assistant] MCP server ready on stdio (publishing ${adapter ? "enabled" : "disabled: no LINKEDIN_ACCESS_TOKEN"})`,
);
