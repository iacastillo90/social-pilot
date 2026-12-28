#!/usr/bin/env node
/**
 * Servidor de archivos: corre en el computador de la persona (no en Docker) y
 * deja al asistente usar solo las carpetas que se le pasan. Uso:
 *   corepack pnpm start:files <carpeta> [otra carpeta…]
 *   corepack pnpm start:files --show-token
 * Variables: FILES_PORT (default 8791), FILES_HOST (default 127.0.0.1),
 * FILES_TOKEN (si falta se genera), FILES_STATE_DIR (default ~/.social-pilot-files:
 * contraseña y papelera) y FILES_ALLOWED_HOSTS (lista separada por comas).
 */
import os from "node:os";
import path from "node:path";

import { MIN_TOKEN_LENGTH, parseList, resolveAccessToken } from "@social-pilot/core";

import { createFilesServer } from "./files/server.js";
import { FilesError, FileWorkspace } from "./files/workspace.js";
import { startMcpHttpServer } from "./http.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const stateDir = path.resolve(process.env.FILES_STATE_DIR?.trim() || path.join(os.homedir(), ".social-pilot-files"));
  const access = await resolveAccessToken({ envValue: process.env.FILES_TOKEN, storageDir: stateDir, fileName: "files.token" });
  if (access.token.length < MIN_TOKEN_LENGTH) throw new FilesError(`FILES_TOKEN necesita al menos ${MIN_TOKEN_LENGTH} caracteres.`);
  if (args.includes("--show-token")) {
    console.log(access.token);
    return;
  }
  const unknown = args.find((arg) => arg.startsWith("--"));
  if (unknown) throw new FilesError(`Opción desconocida: ${unknown}.`);

  const port = Number(process.env.FILES_PORT?.trim() || "8791");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new FilesError("FILES_PORT tiene que ser un puerto entre 1 y 65535.");
  const host = process.env.FILES_HOST?.trim() || "127.0.0.1";
  const files = await FileWorkspace.open({ folders: args, stateDir });
  const running = await startMcpHttpServer(undefined, {
    port,
    host,
    authToken: access.token,
    allowedHosts: ["localhost", "127.0.0.1", "[::1]", "host.docker.internal", ...parseList(process.env.FILES_ALLOWED_HOSTS)],
    createServer: () => createFilesServer(files),
  });

  console.log(`Servidor de archivos en http://${running.host}:${running.port}${running.path}`);
  console.log(`Carpetas: ${files.roots.join(", ")}`);
  console.log(`Contraseña: corepack pnpm start:files --show-token`);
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
