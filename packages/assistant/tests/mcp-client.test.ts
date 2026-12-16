import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import {
  createMCPClient,
  parseHttpMessages,
  parseSseMessages,
  type MCPClient,
} from "../src/mcp-client.js";

type RpcRequest = { jsonrpc: string; id?: number; method: string; params?: Record<string, unknown> };

function writeSse(res: import("node:http").ServerResponse, payload: unknown): void {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
}

describe("parseHttpMessages", () => {
  it("parses JSON responses", () => {
    expect(parseHttpMessages("application/json", '{"jsonrpc":"2.0","id":1,"result":{"ok":true}}')).toEqual([
      { jsonrpc: "2.0", id: 1, result: { ok: true } },
    ]);
  });

  it("parses SSE responses and ignores keep-alives", () => {
    const body = [
      ": keep-alive",
      "",
      'data: {"jsonrpc":"2.0","id":2,"result":{"tools":[]}}',
      "",
    ].join("\n");
    expect(parseSseMessages(body)).toEqual([{ jsonrpc: "2.0", id: 2, result: { tools: [] } }]);
  });
});

describe("MCPClient HTTP transport", () => {
  let server: Server | undefined;
  let client: MCPClient | undefined;

  afterEach(async () => {
    await client?.disconnect();
    client = undefined;
    if (server) {
      await new Promise<void>((resolve) => server?.close(() => resolve()));
      server = undefined;
    }
  });

  it("initializes over SSE and calls a tool, sending the bearer token on every request", async () => {
    const seen: string[] = [];
    const auth = new Set<string | undefined>();

    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk: Buffer) => {
        raw += chunk.toString();
      });
      req.on("end", () => {
        const message = JSON.parse(raw) as RpcRequest;
        seen.push(message.method);
        auth.add(req.headers.authorization);

        if (message.method === "notifications/initialized") {
          res.writeHead(202).end();
          return;
        }

        if (message.method === "initialize") {
          writeSse(res, {
            jsonrpc: "2.0",
            id: message.id,
            result: { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "fake", version: "1" } },
          });
          return;
        }

        if (message.method === "tools/list") {
          writeSse(res, {
            jsonrpc: "2.0",
            id: message.id,
            result: {
              tools: [
                { name: "list_pending", description: "Lista pendientes", inputSchema: { type: "object" } },
              ],
            },
          });
          return;
        }

        if (message.method === "tools/call" && message.params?.name === "broken") {
          writeSse(res, {
            jsonrpc: "2.0",
            id: message.id,
            result: { isError: true, content: [{ type: "text", text: "Cupo agotado" }] },
          });
          return;
        }

        if (message.method === "tools/call") {
          writeSse(res, {
            jsonrpc: "2.0",
            id: message.id,
            result: { content: [{ type: "text", text: "2 pendientes" }] },
          });
          return;
        }

        res.writeHead(500).end();
      });
    });

    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    client = createMCPClient({
      config: { transport: "http", httpUrl: `http://127.0.0.1:${port}/mcp`, authToken: "mcp-token" },
      onError: (error) => {
        throw error;
      },
    });

    await client.connect();

    expect(seen).toEqual(["initialize", "notifications/initialized", "tools/list"]);
    expect(client.getTools().map((tool) => tool.name)).toEqual(["list_pending"]);
    await expect(client.callTool("list_pending", {})).resolves.toBe("2 pendientes");
    expect([...auth]).toEqual(["Bearer mcp-token"]);
    // Un error de la herramienta se informa como error, no como resultado.
    await expect(client.callTool("broken", {})).rejects.toThrow("Cupo agotado");
    await expect(client.listTools()).resolves.toHaveLength(1);

    const cancelled = new AbortController();
    cancelled.abort();
    await expect(client.callTool("list_pending", {}, { signal: cancelled.signal })).rejects.toThrow();
  });
});
