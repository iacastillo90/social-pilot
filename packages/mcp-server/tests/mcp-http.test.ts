import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createApprovalsStore,
  createAuditLog,
  createDraftLog,
  FileQuotaStore,
  loadConfig,
} from "@social-pilot/core";

import { resolveMcpHttpAuth } from "../src/http-auth.js";
import { startMcpHttpServer, type RunningMcpHttpServer, type StartMcpHttpServerOptions } from "../src/http.js";
import { ASSISTANT_TOOLS, TOOL_CONTRACTS } from "../src/index.js";

describe("MCP HTTP server", () => {
  let tempDir: string;
  let running: RunningMcpHttpServer | undefined;
  let client: Client | undefined;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-http-test-"));
  });

  afterEach(async () => {
    await client?.close().catch(() => {});
    await running?.close().catch(() => {});
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    client = undefined;
    running = undefined;
  });

  async function serve(options: Partial<StartMcpHttpServerOptions> = {}): Promise<RunningMcpHttpServer> {
    running = await startMcpHttpServer(
      {
        approvalsStore: createApprovalsStore(tempDir),
        auditLog: createAuditLog(tempDir),
        quotaStore: new FileQuotaStore(tempDir, loadConfig().quota, "America/Santiago"),
        draftLog: createDraftLog(tempDir),
      },
      { port: 0, host: "127.0.0.1", ...options },
    );
    return running;
  }

  async function connect(): Promise<{ client: Client; running: RunningMcpHttpServer }> {
    running = await startMcpHttpServer(
      {
        approvalsStore: createApprovalsStore(tempDir),
        auditLog: createAuditLog(tempDir),
        quotaStore: new FileQuotaStore(tempDir, loadConfig().quota, "America/Santiago"),
        draftLog: createDraftLog(tempDir),
      },
      { port: 0, host: "127.0.0.1" },
    );

    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${running.port}/mcp`));
    client = new Client({ name: "mcp-http-test-client", version: "0.0.0" });
    await client.connect(transport);

    return { client, running };
  }

  it("lists the LinkedIn and assistant tools over Streamable HTTP", async () => {
    const { client } = await connect();

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([...Object.keys(TOOL_CONTRACTS), ...Object.keys(ASSISTANT_TOOLS)].sort());
  });

  it("executes a read-only tool over Streamable HTTP", async () => {
    const { client } = await connect();

    const result = await client.callTool({ name: "linkedin_get_quota_status", arguments: {} });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      timezone: string;
      used: { publish_post: number };
    };
    expect(structured.timezone).toBe("America/Santiago");
    expect(structured.used.publish_post).toBe(0);
  });

  it("keeps a fresh server per request in stateless mode", async () => {
    const { client } = await connect();

    const first = await client.callTool({ name: "linkedin_list_pending_actions", arguments: {} });
    const second = await client.callTool({ name: "linkedin_list_pending_actions", arguments: {} });

    expect((first.structuredContent as { actions: unknown[] }).actions).toEqual([]);
    expect((second.structuredContent as { actions: unknown[] }).actions).toEqual([]);
  });

  it("rejects requests outside the MCP endpoint", async () => {
    const { running } = await connect();

    const response = await fetch(`http://127.0.0.1:${running.port}/not-mcp`, { method: "POST" });

    expect(response.status).toBe(404);
    await response.body?.cancel();
  });

  it("rejects non-POST methods on the MCP endpoint", async () => {
    const { running } = await connect();

    const response = await fetch(`http://127.0.0.1:${running.port}/mcp`, { method: "GET" });

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
    await response.body?.cancel();
  });

  describe("access control", () => {
    const INIT = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } },
    };

    /** POST crudo con cabeceras arbitrarias (fetch no deja cambiar Host). */
    function post(port: number, headers: Record<string, string>): Promise<number> {
      return new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port,
            path: "/mcp",
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        req.end(JSON.stringify(INIT));
      });
    }

    it("requires the bearer token and accepts the right one", async () => {
      const server = await serve({ authToken: "mcp-secret-0123456789" });

      expect(await post(server.port, {})).toBe(401);
      expect(await post(server.port, { authorization: "Bearer wrong" })).toBe(401);
      expect(await post(server.port, { authorization: "Bearer mcp-secret-0123456789" })).toBe(200);

      const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`), {
        requestInit: { headers: { Authorization: "Bearer mcp-secret-0123456789" } },
      });
      client = new Client({ name: "mcp-http-auth-client", version: "0.0.0" });
      await client.connect(transport);
      expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    });

    it("rejects a foreign Host header (DNS rebinding) and foreign browser origins", async () => {
      const server = await serve({ allowedHosts: ["127.0.0.1"], allowedOrigins: ["http://localhost:8090"] });

      expect(await post(server.port, { host: "attacker.example" })).toBe(403);
      expect(await post(server.port, { origin: "https://evil.example" })).toBe(403);
      expect(await post(server.port, { origin: "http://localhost:8090" })).toBe(200);
      expect(await post(server.port, {})).toBe(200);
    });

    it("answers the health check without a token", async () => {
      const server = await serve({ authToken: "mcp-secret-0123456789" });

      const response = await fetch(`http://127.0.0.1:${server.port}/healthz`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
    });

    it("generates a shared token file when MCP_HTTP_TOKEN is missing", async () => {
      const first = await resolveMcpHttpAuth({}, tempDir);
      const second = await resolveMcpHttpAuth({}, tempDir);

      expect(first.token).toBeTruthy();
      expect(second.token).toBe(first.token);
      expect(first.description).not.toContain(first.token!);
      expect((await resolveMcpHttpAuth({ MCP_HTTP_AUTH: "off" }, tempDir)).token).toBeUndefined();
      await expect(resolveMcpHttpAuth({ MCP_HTTP_AUTH: "off", NODE_ENV: "production" }, tempDir)).rejects.toThrow();
    });

    it("refuses a short MCP_HTTP_TOKEN in production", async () => {
      await expect(resolveMcpHttpAuth({ MCP_HTTP_TOKEN: "abc", NODE_ENV: "production" }, tempDir)).rejects.toThrow(/MCP_HTTP_TOKEN.*16/);
      await expect(resolveMcpHttpAuth({ MCP_HTTP_TOKEN: "abc" }, tempDir)).resolves.toMatchObject({ token: "abc" });
      await expect(resolveMcpHttpAuth({ MCP_HTTP_TOKEN: "mcp-token-0123456789", NODE_ENV: "production" }, tempDir)).resolves.toMatchObject({
        token: "mcp-token-0123456789",
      });
    });
  });
});
