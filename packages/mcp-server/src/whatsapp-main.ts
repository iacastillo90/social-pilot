#!/usr/bin/env node
/**
 * Servidor de WhatsApp Web: corre en el computador de la persona (no en Docker) y
 * habla con la extensión de `apps/whatsapp-extension`. Uso:
 *   corepack pnpm start:whatsapp
 *   corepack pnpm start:whatsapp --show-token
 * Variables: WHATSAPP_WEB_PORT (default 8792), WHATSAPP_WEB_HOST (default 127.0.0.1),
 * WHATSAPP_WEB_TOKEN (si falta se genera) y WHATSAPP_WEB_STATE_DIR (default ~/.social-pilot-whatsapp).
 */
import os from "node:os";
import path from "node:path";

import { MIN_TOKEN_LENGTH, resolveAccessToken } from "@social-pilot/core";

import { startMcpHttpServer } from "./http.js";
import { WhatsAppWebBridge } from "./whatsapp-web/bridge.js";
import { createExtensionRoutes, createWhatsAppWebServer } from "./whatsapp-web/server.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const stateDir = path.resolve(process.env.WHATSAPP_WEB_STATE_DIR?.trim() || path.join(os.homedir(), ".social-pilot-whatsapp"));
  const access = await resolveAccessToken({ envValue: process.env.WHATSAPP_WEB_TOKEN, storageDir: stateDir, fileName: "whatsapp.token" });
  if (access.token.length < MIN_TOKEN_LENGTH) throw new Error(`WHATSAPP_WEB_TOKEN necesita al menos ${MIN_TOKEN_LENGTH} caracteres.`);
  if (args.includes("--show-token")) {
    console.log(access.token);
    return;
  }
  if (args.length) throw new Error(`Opción desconocida: ${args[0]}.`);

  const port = Number(process.env.WHATSAPP_WEB_PORT?.trim() || "8792");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("WHATSAPP_WEB_PORT tiene que ser un puerto entre 1 y 65535.");
  const host = process.env.WHATSAPP_WEB_HOST?.trim() || "127.0.0.1";
  const bridge = new WhatsAppWebBridge();
  const running = await startMcpHttpServer(undefined, {
    port,
    host,
    authToken: access.token,
    allowedHosts: ["localhost", "127.0.0.1", "[::1]", "host.docker.internal", host],
    createServer: () => createWhatsAppWebServer(bridge),
    routes: createExtensionRoutes(bridge, access.token),
  });

  console.log(`Servidor de WhatsApp Web en http://${running.host}:${running.port}${running.path}`);
  console.log("Contraseña: corepack pnpm start:whatsapp --show-token");
  console.log("Para cortarlo: Ctrl+C.");
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void running.close().finally(() => process.exit(0));
    });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
