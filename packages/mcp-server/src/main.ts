#!/usr/bin/env node
/**
 * Entrypoint del servidor MCP por stdio. Uso:
 *   node packages/mcp-server/dist/main.js
 * Publica con las credenciales de LinkedIn guardadas desde el dashboard o, si no
 * hay, con LINKEDIN_ACCESS_TOKEN. Sin ninguna, el servidor arranca igual
 * (borradores, cola, cupos) y linkedin_execute_approved devuelve un error visible.
 */
import { createPublisherResolver } from "@social-pilot/adapters";
import {
  createApprovalsStore,
  createAuditLog,
  createCredentialsStore,
  createDraftLog,
  createQuotaStore,
} from "@social-pilot/core";

import { startMcpServer } from "./index.js";

const resolvePublisher = createPublisherResolver(createCredentialsStore());

await startMcpServer({
  approvalsStore: createApprovalsStore(),
  auditLog: createAuditLog(),
  quotaStore: createQuotaStore(),
  draftLog: createDraftLog(),
  resolvePublisher,
});

// stdout es el canal MCP: los mensajes de diagnóstico van a stderr.
const publishing = await resolvePublisher().then(Boolean).catch(() => false);
console.error(`[linkedin-assistant] MCP server ready on stdio (publishing ${publishing ? "enabled" : "disabled"})`);
