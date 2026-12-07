#!/usr/bin/env node
import { createPublisherResolver } from "@social-pilot/adapters";
import {
  createApprovalsStore,
  createAuditLog,
  createCredentialsStore,
  createDraftLog,
  createProfileStore,
  createQuotaStore,
  loadConfig,
} from "@social-pilot/core";

import { createApiServer, createMediaStore } from "./index.js";

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "127.0.0.1";
const credentials = createCredentialsStore();
const resolvePublisher = createPublisherResolver(credentials);
const publicUrl = process.env.PUBLIC_URL?.trim() || "http://localhost:5173";
const authToken = process.env.DASHBOARD_TOKEN?.trim() || undefined;

const mediaStore = createMediaStore();
const profileStore = createProfileStore();

const server = createApiServer({
  approvalsStore: createApprovalsStore(),
  auditLog: createAuditLog(),
  quotaStore: createQuotaStore(),
  draftLog: createDraftLog(),
  mediaStore,
  profileStore,
  resolvePublisher,
  credentials,
  publicUrl,
  authToken,
});

server.listen(port, host, async () => {
  const config = loadConfig();
  const publisher = await resolvePublisher().catch(() => undefined);
  console.log(
    `[social-pilot api] listening on http://${host}:${port} · storage ${config.storageDir} · ` +
      `media ${mediaStore.mode} · ` +
      `publishing ${publisher ? "enabled" : "disabled (no LinkedIn token)"} · ` +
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
