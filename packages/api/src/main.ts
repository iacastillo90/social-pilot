#!/usr/bin/env node
import { createPublisherFromEnv } from "@social-pilot/adapters";
import { createApprovalsStore, createAuditLog, createDraftLog, createQuotaStore, loadConfig } from "@social-pilot/core";

import { createApiServer } from "./index.js";

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "127.0.0.1";
const publisher = createPublisherFromEnv();
const authToken = process.env.DASHBOARD_TOKEN?.trim() || undefined;

const server = createApiServer({
  approvalsStore: createApprovalsStore(),
  auditLog: createAuditLog(),
  quotaStore: createQuotaStore(),
  draftLog: createDraftLog(),
  publisher,
  authToken,
});

server.listen(port, host, () => {
  const config = loadConfig();
  console.log(
    `[social-pilot api] listening on http://${host}:${port} · storage ${config.storageDir} · ` +
      `publishing ${publisher ? "enabled" : "disabled (no LINKEDIN_ACCESS_TOKEN)"} · ` +
      `auth ${authToken ? "token" : "none"}`,
  );
});

function shutdown(): void {
  server.close(() => process.exit(0));
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

// Un error inesperado se registra con contexto en vez de tumbar el contenedor en silencio.
process.on("unhandledRejection", (reason) => {
  console.error("[social-pilot api] unhandled rejection:", reason);
});
