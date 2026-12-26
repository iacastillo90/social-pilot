#!/usr/bin/env node
/**
 * Entrypoint del servidor MCP por Streamable HTTP. Uso:
 *   node packages/mcp-server/dist/http-main.js
 * Variables: MCP_HTTP_PORT (default 8788), MCP_HTTP_HOST (default 127.0.0.1),
 * MCP_HTTP_TOKEN (si falta se genera `mcp-http.token` en el almacenamiento),
 * MCP_HTTP_ALLOWED_HOSTS y MCP_HTTP_ALLOWED_ORIGINS (listas separadas por comas).
 * Mismo modelo de aprobación que stdio: ninguna herramienta aprueba; un humano
 * aprueba desde la CLI o el dashboard.
 */
import { calDavConfigFromEnv, createCalDavSource, createNetworkPublisherResolver, createPublisherResolver } from "@social-pilot/adapters";
import {
  createApprovalsStore,
  createAuditLog,
  createCredentialsStore,
  createDraftLog,
  createLogger,
  createQuotaStore,
  loadConfig,
  parseList,
  parseLogLevel,
} from "@social-pilot/core";

const logger = createLogger({ service: "mcp-http", level: parseLogLevel(process.env.LOG_LEVEL) });

import { DEFAULT_ALLOWED_HOSTS, resolveMcpHttpAuth } from "./http-auth.js";
import { startMcpHttpServer } from "./http.js";

const port = Number(process.env.MCP_HTTP_PORT ?? "8788");
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error(`MCP_HTTP_PORT must be an integer between 0 and 65535, got "${process.env.MCP_HTTP_PORT}"`);
}

const host = process.env.MCP_HTTP_HOST ?? "127.0.0.1";
const credentials = createCredentialsStore();
const resolvePublisher = createPublisherResolver(credentials);
// Sin almacén de medios en este proceso: lo que lleve imagen o video se ejecuta desde el dashboard.
const resolveNetworkPublisher = createNetworkPublisherResolver({ credentials, env: process.env });
const auth = await resolveMcpHttpAuth(process.env, loadConfig().storageDir);
// Calendarios propios por CalDAV (solo lectura): así también los ve la voz.
const calDav = calDavConfigFromEnv(process.env);
if (calDav && "error" in calDav) console.error(`[social-pilot mcp-http] calendario apagado: ${calDav.error}`);
const externalCalendar = calDav && "config" in calDav ? createCalDavSource(calDav.config) : undefined;

const running = await startMcpHttpServer(
  {
    approvalsStore: createApprovalsStore(),
    auditLog: createAuditLog(),
    quotaStore: createQuotaStore(),
    draftLog: createDraftLog(),
    resolvePublisher,
    resolveNetworkPublisher,
    ...(externalCalendar ? { externalCalendar } : {}),
  },
  {
    port,
    host,
    authToken: auth.token,
    allowedHosts: [...DEFAULT_ALLOWED_HOSTS, ...parseList(process.env.MCP_HTTP_ALLOWED_HOSTS)],
    allowedOrigins: parseList(process.env.MCP_HTTP_ALLOWED_ORIGINS),
    logger,
  },
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void running
      .close()
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  });
}

const publishing = await resolvePublisher().then(Boolean).catch(() => false);
logger.info("listening", {
  url: `http://${running.host}:${running.port}${running.path}`,
  publishing: publishing ? "enabled" : "disabled",
  auth: auth.description,
});
