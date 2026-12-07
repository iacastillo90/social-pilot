import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import { createMcpServer, type ServerDependencies } from "./index.js";

export type StartMcpHttpServerOptions = {
  port: number;
  host?: string;
  path?: string;
};

export type RunningMcpHttpServer = {
  readonly host: string;
  readonly port: number;
  readonly path: string;
  close: () => Promise<void>;
};

/**
 * Servidor MCP por Streamable HTTP en modo stateless: cada request arma su
 * propio `McpServer` + transport y se descarta al terminar. No mantiene sesiones
 * ni estado entre requests; el estado real vive en los stores de `deps`.
 */
export async function startMcpHttpServer(
  deps?: ServerDependencies,
  options: StartMcpHttpServerOptions = { port: 8788 },
): Promise<RunningMcpHttpServer> {
  const host = options.host ?? "127.0.0.1";
  const mcpPath = options.path ?? "/mcp";

  const httpServer = createServer((request, response) => {
    void handleRequest(request, response).catch((error: unknown) => {
      if (response.headersSent) {
        response.end();
        return;
      }
      response.statusCode = 500;
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        }),
      );
      console.error("[linkedin-assistant] MCP HTTP request failed", error);
    });
  });

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? mcpPath, `http://${request.headers.host ?? "localhost"}`);
    if (url.pathname !== mcpPath) {
      response.statusCode = 404;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ error: `Not found. The MCP endpoint is ${mcpPath}` }));
      return;
    }

    if (request.method !== "POST") {
      response.statusCode = 405;
      response.setHeader("content-type", "application/json");
      response.setHeader("allow", "POST");
      response.end(
        JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }),
      );
      return;
    }

    const server = createMcpServer(deps);
    // Sin sessionIdGenerator el transport queda en modo stateless (sin sesiones).
    const transport = new StreamableHTTPServerTransport();

    response.on("close", () => {
      void transport.close();
      void server.close();
    });

    await server.connect(transport);
    await transport.handleRequest(request, response);
  }

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(options.port, host, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  const address = httpServer.address();
  const boundPort = typeof address === "object" && address !== null ? address.port : options.port;

  return {
    host,
    port: boundPort,
    path: mcpPath,
    close: () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
