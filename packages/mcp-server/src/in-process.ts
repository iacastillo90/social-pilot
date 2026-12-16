import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createMcpServer, type ServerDependencies } from "./index.js";

export type InProcessTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
};

export type InProcessToolProvider = {
  listTools(options?: { signal?: AbortSignal | undefined }): Promise<InProcessTool[]>;
  callTool(name: string, args: Record<string, unknown>, options?: { signal?: AbortSignal | undefined }): Promise<string>;
  close(): Promise<void>;
};

/**
 * Las mismas herramientas del servidor MCP, en el mismo proceso: un cliente MCP
 * real conectado por un transporte en memoria. La API del dashboard las usa
 * para el chat sin depender de que el servicio `mcp-http` esté levantado, y con
 * la misma validación, descripciones y reglas de aprobación.
 */
export function createInProcessToolProvider(deps?: ServerDependencies): InProcessToolProvider {
  let connecting: Promise<Client> | null = null;

  async function client(): Promise<Client> {
    connecting ??= (async () => {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = createMcpServer(deps);
      await server.connect(serverTransport);
      const mcpClient = new Client({ name: "social-pilot-api", version: "1.0.0" });
      await mcpClient.connect(clientTransport);
      return mcpClient;
    })();
    try {
      return await connecting;
    } catch (error) {
      connecting = null;
      throw error;
    }
  }

  return {
    async listTools(options = {}) {
      const result = await (await client()).listTools(undefined, options.signal ? { signal: options.signal } : undefined);
      return result.tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        inputSchema: tool.inputSchema as Record<string, unknown>,
        ...(tool.annotations ? { annotations: tool.annotations as Record<string, unknown> } : {}),
      }));
    },
    async callTool(name, args, options = {}) {
      options.signal?.throwIfAborted();
      const result = await (await client()).callTool(
        { name, arguments: args },
        undefined,
        options.signal ? { signal: options.signal } : undefined,
      );
      const content = Array.isArray(result.content) ? (result.content as Array<{ type: string; text?: string }>) : [];
      const text = content
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n");
      if (result.isError) throw new Error(text || `La herramienta ${name} falló.`);
      return text;
    },
    async close() {
      const current = connecting;
      connecting = null;
      if (current) await (await current).close().catch(() => undefined);
    },
  };
}
