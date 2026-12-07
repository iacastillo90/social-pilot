import fs from "node:fs/promises";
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

import { startMcpHttpServer, type RunningMcpHttpServer } from "../src/http.js";
import { TOOL_CONTRACTS } from "../src/index.js";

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

  it("lists the six LinkedIn tools over Streamable HTTP", async () => {
    const { client } = await connect();

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(TOOL_CONTRACTS).sort());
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
});
