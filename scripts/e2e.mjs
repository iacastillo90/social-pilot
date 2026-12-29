#!/usr/bin/env node
/**
 * Prueba de punta a punta sobre lo compilado (`pnpm build` antes):
 * arranca la API y el servidor MCP como procesos reales, con un almacenamiento
 * temporal y sin credenciales de ninguna red, y recorre el flujo
 * borrador → pendiente → aprobación humana → ejecución.
 *
 * Sin credenciales, ejecutar debe fallar de forma visible y la acción debe
 * quedar aprobada: nunca se simula una publicación. No llama a ninguna red real.
 *
 * Uso: node scripts/e2e.mjs
 */
/* global process, console, fetch, setTimeout, clearTimeout */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = "e2e-dashboard-token-0123456789abcdef";
const CLIENT = { "x-social-pilot-client": "e2e" };

/** Variables que podrían dar credenciales reales: fuera del entorno de la prueba. */
const SECRET_PREFIXES = ["LINKEDIN_", "FACEBOOK_", "INSTAGRAM_", "TIKTOK_", "WHATSAPP_", "TELEGRAM_", "BLUESKY_", "EVOLUTION_", "OPENAI_", "ANTHROPIC_"];

const children = [];
let failures = 0;

function check(condition, label, detail) {
  if (condition) {
    console.log(`  ✓ ${label}`);
  } else {
    failures += 1;
    console.error(`  ✗ ${label}${detail === undefined ? "" : `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
  }
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function cleanEnv(extra) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!SECRET_PREFIXES.some((prefix) => key.startsWith(prefix))) env[key] = value;
  }
  return { ...env, NODE_ENV: "test", ...extra };
}

function start(script, env, stdio = ["ignore", "pipe", "pipe"]) {
  const child = spawn(process.execPath, [path.join(root, script)], { cwd: root, env, stdio });
  let log = "";
  child.stderr?.on("data", (chunk) => {
    log += chunk;
  });
  child.logs = () => log;
  children.push(child);
  return child;
}

async function waitForHealth(base, api) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (api.exitCode !== null) throw new Error(`La API terminó al arrancar:\n${api.logs()}`);
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch {
      // Todavía no escucha.
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`La API no respondió /api/health a tiempo:\n${api.logs()}`);
}

function client(base) {
  return async function call(method, route, body, { auth = true } = {}) {
    const headers = { ...CLIENT, ...(auth ? { authorization: `Bearer ${TOKEN}` } : {}) };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${base}${route}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = text;
    }
    return { status: res.status, body: json };
  };
}

/** Cliente JSON-RPC mínimo sobre el stdio del servidor MCP. */
function mcpClient(child) {
  let buffer = "";
  let nextId = 1;
  const waiting = new Map();
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      if (message.id !== undefined && waiting.has(message.id)) {
        waiting.get(message.id)(message);
        waiting.delete(message.id);
      }
    }
  });
  return {
    request(method, params) {
      const id = nextId++;
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`MCP sin respuesta a ${method}:\n${child.logs()}`)), 15_000);
        waiting.set(id, (message) => {
          clearTimeout(timer);
          resolve(message);
        });
      });
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) })}\n`);
    },
  };
}

/** Servidor MCP simulado: cuenta cada llamada. `slow` recibe y no contesta nunca. */
async function fakeConnector() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      if (req.method !== "POST") return res.writeHead(405).end();
      const { id, method, params } = JSON.parse(raw);
      if (id === undefined) return res.writeHead(202).end();
      const reply = (result) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
      if (method === "initialize") {
        return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "simulado", version: "0" } });
      }
      if (method === "tools/list") return reply({ tools: ["quick", "late", "slow"].map((name) => ({ name, inputSchema: { type: "object" } })) });
      calls.push(params.name);
      const done = () => reply({ content: [{ type: "text", text: "hecho (simulado)" }] });
      if (params.name === "quick") done();
      if (params.name === "late") setTimeout(done, 1000);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    count: (name) => calls.filter((c) => c === name).length,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function until(fn, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value || Date.now() > deadline) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** La voz aprueba desde otro proceso, la API ejecuta, y matarla a mitad no repite el envío. */
async function approveAndExecute({ call, storage, env, base, api }) {
  const connector = await fakeConnector();
  try {
    const created = await call("POST", "/api/connectors", { id: "sim", name: "Simulado", url: connector.url });
    check(created.status < 300 && created.body?.state === "ok", "el conector simulado se conecta", created.body);

    // Mismo código que usa el servidor de voz: sin publicadores ni conectores.
    const core = await import(pathToFileURL(path.join(root, "packages/core/dist/index.js")).href);
    const approvalsStore = core.createApprovalsStore(storage);
    const voice = new core.ActionService({ approvalsStore, auditLog: core.createAuditLog(storage), quotaStore: core.createQuotaStore(storage) });
    const queue = (tool) => voice.queueConnectorCall({ connector: "sim", connectorName: "Simulado", tool, args: {} });
    const press = (action) => voice.approve(action.id, { by: "e2e (dispositivo)", expectedHash: action.payloadHash, execute: { channel: "voice", ref: "dev" } });
    const statusOf = async (action) => (await approvalsStore.get(action.id))?.status;

    const old = await queue("quick");
    await voice.approve(old.id, { by: "e2e", expectedHash: old.payloadHash });

    // Programador apagado (1 h): si sale, es porque el ejecutor despertó.
    const quick = await queue("quick");
    const pressedAt = Date.now();
    await press(quick);
    const done = await until(async () => (await statusOf(quick)) === "executed");
    check(done, "aprobar desde otro proceso despierta a la API", await statusOf(quick));
    console.log(`    (en ${Date.now() - pressedAt} ms)`);
    check(connector.count("quick") === 1, "salió una sola vez", connector.count("quick"));

    const both = await queue("quick");
    const web = () => call("POST", `/api/actions/${both.id}/approve`, { payloadHash: both.payloadHash, execute: true });
    const race = await Promise.allSettled([web(), web(), press(both)]);
    await until(async () => (await statusOf(both)) === "executed");
    const won = race.filter((r) => r.status === "fulfilled" && (r.value.status === undefined || r.value.status === 200 || r.value.status === "approved")).length;
    check(won === 1 && connector.count("quick") === 2, "doble pulsación y dos canales a la vez: un solo envío", { won, sent: connector.count("quick") });

    const slow = await queue("slow");
    await press(slow);
    await until(() => connector.count("slow") === 1);
    api.kill("SIGKILL");
    await new Promise((resolve) => (api.exitCode !== null || api.signalCode ? resolve() : api.once("exit", resolve)));
    check((await statusOf(slow)) === "executing", "la API muere con el envío en curso", await statusOf(slow));

    // Aprobada mientras la API estaba caída: sale al volver.
    const waiting = await queue("quick");
    await press(waiting);
    const second = start("packages/api/dist/main.js", env);
    await waitForHealth(base, second);
    await until(async () => (await statusOf(waiting)) === "executed");
    check((await statusOf(waiting)) === "executed" && connector.count("quick") === 3, "lo aprobado con la API caída sale una vez al volver", connector.count("quick"));
    const doubtful = await approvalsStore.get(slow.id);
    check(doubtful?.status === "failed" && doubtful.uncertain === true, "el envío cortado queda incierto", doubtful);
    check(connector.count("slow") === 1, "y no se reintenta", connector.count("slow"));
    check((await statusOf(old)) === "approved", "una acción aprobada de antes no se dispara", await statusOf(old));

    const late = await queue("late");
    await press(late);
    await until(() => connector.count("late") === 1);
    second.kill("SIGTERM");
    await new Promise((resolve) => second.once("exit", resolve));
    check((await statusOf(late)) === "executed", "un apagado normal espera el envío en curso", await statusOf(late));
    await waitForHealth(base, start("packages/api/dist/main.js", env)); // Lo que sigue usa la API.
  } finally {
    connector.close();
  }
}

async function main() {
  const storage = await mkdtemp(path.join(os.tmpdir(), "social-pilot-e2e-"));
  try {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const env = cleanEnv({
      SOCIAL_PILOT_STORAGE_DIR: storage,
      PORT: String(port),
      HOST: "127.0.0.1",
      DASHBOARD_TOKEN: TOKEN,
      SOCIAL_PILOT_SCHEDULER_MS: "3600000",
    });

    console.log("API");
    const api = start("packages/api/dist/main.js", env);
    await waitForHealth(base, api);
    const call = client(base);

    const anonymous = await call("GET", "/api/actions", undefined, { auth: false });
    check(anonymous.status === 401, "sin token, /api/actions responde 401", anonymous.status);

    const config = await call("GET", "/api/config");
    check(config.status === 200 && config.body?.publishingEnabled === false, "sin credenciales, LinkedIn no puede publicar", config.body);
    const connected = Object.entries(config.body?.networks ?? {}).filter(([, ready]) => ready);
    check(config.body?.networks && connected.length === 0, "sin credenciales ninguna otra red está conectada", config.body?.networks);

    const draft = await call("POST", "/api/posts", { text: "Prueba e2e de LinkedIn", visibility: "PUBLIC" });
    check(draft.status === 201 && draft.body?.status === "pending", "un borrador de LinkedIn queda pendiente", draft.body);
    const { id, payloadHash } = draft.body ?? {};

    const early = await call("POST", `/api/actions/${id}/execute`, {});
    check(early.status === 409, "no se ejecuta sin aprobación humana", early);

    const wrongHash = await call("POST", `/api/actions/${id}/approve`, { reviewer: "e2e", payloadHash: "0".repeat(64) });
    check(wrongHash.status === 409, "aprobar con otro hash se rechaza", wrongHash);

    const approved = await call("POST", `/api/actions/${id}/approve`, { reviewer: "e2e", payloadHash });
    check(approved.status === 200 && approved.body?.status === "approved", "aprobar con el hash revisado funciona", approved.body);

    const executed = await call("POST", `/api/actions/${id}/execute`, {});
    check(executed.status === 502 && /No adapter configured/.test(executed.body?.error ?? ""), "sin credenciales, ejecutar falla de forma visible", executed);
    const after = await call("GET", `/api/actions/${id}`);
    check(after.body?.status === "approved", "la acción sigue aprobada: no se simula la publicación", after.body?.status);

    const fbDraft = await call("POST", "/api/posts", { network: "facebook", text: "Prueba e2e de Facebook", visibility: "PUBLIC" });
    check(fbDraft.status === 201 && fbDraft.body?.network === "facebook", "un borrador de Facebook queda en la cola", fbDraft.body);
    const igDraft = await call("POST", "/api/posts", { network: "instagram", text: "Sin imagen", visibility: "PUBLIC" });
    check(igDraft.status === 400, "Instagram sin imagen se rechaza", igDraft);
    const rejected = await call("POST", `/api/actions/${fbDraft.body?.id}/reject`, { reviewer: "e2e", payloadHash: fbDraft.body?.payloadHash, reason: "prueba" });
    check(rejected.body?.status === "rejected", "rechazar un borrador funciona", rejected.body);

    const message = await call("POST", "/api/messages", { to: "+56 9 1234 5678", text: "Hola desde la prueba e2e" });
    check(message.status === 201 && message.body?.type === "send_message", "un mensaje de WhatsApp queda pendiente", message.body);

    const facebookOnly = await call("GET", "/api/actions?network=facebook");
    check(facebookOnly.body?.actions?.length === 1, "el filtro por red devuelve solo Facebook", facebookOnly.body?.actions?.length);

    console.log("Aprobar y ejecutar (conector simulado en 127.0.0.1)");
    await approveAndExecute({ call, storage, env, base, api });

    console.log("MCP (stdio, mismo almacenamiento)");
    const mcpProcess = start("packages/mcp-server/dist/main.js", env, ["pipe", "pipe", "pipe"]);
    const mcp = mcpClient(mcpProcess);
    const init = await mcp.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "social-pilot-e2e", version: "0.0.0" },
    });
    check(!init.error, "el servidor MCP inicia", init.error);
    mcp.notify("notifications/initialized");

    const tools = await mcp.request("tools/list", {});
    const names = (tools.result?.tools ?? []).map((t) => t.name);
    for (const name of ["linkedin_draft_post", "social_draft_post", "whatsapp_draft_message", "whatsapp_prepare_message", "linkedin_execute_approved"]) {
      check(names.includes(name), `MCP ofrece ${name}`, names);
    }

    const mcpDraft = await mcp.request("tools/call", {
      name: "social_draft_post",
      arguments: { network: "tiktok", text: "TikTok sin video" },
    });
    check(mcpDraft.result?.isError === true, "MCP rechaza TikTok sin video con un error visible", mcpDraft.result);

    const mcpPost = await mcp.request("tools/call", {
      name: "linkedin_draft_post",
      arguments: { text: "Borrador desde MCP", visibility: "PUBLIC" },
    });
    const mcpActionId = mcpPost.result?.structuredContent?.actionId;
    check(!mcpPost.result?.isError && typeof mcpActionId === "string", "MCP crea un borrador pendiente", mcpPost.result);

    const seen = await call("GET", `/api/actions/${mcpActionId}`);
    check(seen.body?.status === "pending", "la API ve el borrador creado por MCP", seen.body);
  } finally {
    for (const child of children) child.kill("SIGTERM");
    await rm(storage, { recursive: true, force: true });
  }

  if (failures) {
    console.error(`\n${failures} comprobación(es) fallaron.`);
    process.exit(1);
  }
  console.log("\nE2E OK");
}

main().catch((error) => {
  for (const child of children) child.kill("SIGTERM");
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
