#!/usr/bin/env node
/**
 * Entrypoint del servidor MCP por stdio. Uso:
 *   node packages/mcp-server/dist/main.js
 * Publica con las credenciales de LinkedIn guardadas desde el dashboard o, si no
 * hay, con LINKEDIN_ACCESS_TOKEN. Sin ninguna, el servidor arranca igual
 * (borradores, cola, cupos) y linkedin_execute_approved devuelve un error visible.
 */
import { createNetworkPublisherResolver, createPublisherResolver } from "@social-pilot/adapters";
import {
  createApprovalsStore,
  createAuditLog,
  createCredentialsStore,
  createDraftLog,
  createQuotaStore,
} from "@social-pilot/core";

import { startMcpServer } from "./index.js";

const credentials = createCredentialsStore();
const resolvePublisher = createPublisherResolver(credentials);
// Sin almacén de medios en este proceso: Facebook y WhatsApp con texto funcionan;
// lo que lleve imagen o video se ejecuta desde el dashboard.
const resolveNetworkPublisher = createNetworkPublisherResolver({ credentials, env: process.env });

await startMcpServer({
  approvalsStore: createApprovalsStore(),
  auditLog: createAuditLog(),
  quotaStore: createQuotaStore(),
  draftLog: createDraftLog(),
  resolvePublisher,
  resolveNetworkPublisher,
});

// stdout es el canal MCP: los mensajes de diagnóstico van a stderr.
const publishing = await resolvePublisher().then(Boolean).catch(() => false);
console.error(`[linkedin-assistant] MCP server ready on stdio (publishing ${publishing ? "enabled" : "disabled"})`);
