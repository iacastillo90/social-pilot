import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { bearerToken, createLogger, isHostAllowed, isOriginAllowed, safeTokenEqual, type Logger } from "@social-pilot/core";

import { createMcpServer, type ServerDependencies } from "./index.js";

export type StartMcpHttpServerOptions = {
  port: number;
  host?: string;
  path?: string;
  /** Si se define, cada request al endpoint MCP exige `Authorization: Bearer <token>`. */
  authToken?: string | undefined;
  /** Nombres de host aceptados en la cabecera Host (contra DNS rebinding). Vacío: sin control. */
  allowedHosts?: readonly string[];
  /** Orígenes de navegador aceptados. Sin cabecera Origin la request se acepta (cliente no navegador). */
  allowedOrigins?: readonly string[];
  /** Registro en JSON; por defecto uno con servicio "mcp-http". */
  logger?: Logger | undefined;
  /** Arma el servidor de cada request; por defecto, el de Social Pilot con `deps`. */
  createServer?: (() => McpServer) | undefined;
  /** Rutas propias aparte del MCP, con su propio control de origen y contraseña. Devuelve si atendió el pedido. */
  routes?: ((request: IncomingMessage, response: ServerResponse, pathname: string) => Promise<boolean>) | undefined;
};

/** Ruta sin autenticación para el healthcheck del contenedor. */
export const MCP_HEALTH_PATH = "/healthz";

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
  const logger = options.logger ?? createLogger({ service: "mcp-http" });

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
      logger.error("MCP HTTP request failed", { method: request.method, error });
    });
  });

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? mcpPath, "http://localhost");

    if (!isHostAllowed(request.headers.host, options.allowedHosts ?? [])) {
      return sendError(response, 403, "Host not allowed");
    }
    if (await options.routes?.(request, response, url.pathname)) return;
    if (!isOriginAllowed(request.headers.origin, options.allowedOrigins ?? [])) {
      return sendError(response, 403, "Origin not allowed");
    }

    if (url.pathname === MCP_HEALTH_PATH && request.method === "GET") {
      response.statusCode = 200;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ ok: true }));
      return;
    }

    if (url.pathname !== mcpPath) {
      response.statusCode = 404;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ error: `Not found. The MCP endpoint is ${mcpPath}` }));
      return;
    }

    if (options.authToken && !safeTokenEqual(options.authToken, bearerToken(request.headers.authorization))) {
      response.setHeader("www-authenticate", "Bearer");
      return sendError(response, 401, "Missing or invalid MCP token");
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

    const server = options.createServer?.() ?? createMcpServer(deps);
    // Sin sessionIdGenerator el transport queda en modo stateless (sin sesiones).
    const transport = new StreamableHTTPServerTransport();

    response.on("close", () => {
      void transport.close();
      void server.close();
    });

    await server.connect(transport);
    await transport.handleRequest(request, response);
  }

  function sendError(response: ServerResponse, status: number, message: string): void {
    response.statusCode = status;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }));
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
