import type { ToolDefinition } from "./llm/types.js";

/** Pistas que el servidor MCP declara sobre una herramienta. */
export type ToolAnnotations = {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

export type ToolInfo = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: ToolAnnotations;
};

export type ToolCallOptions = { signal?: AbortSignal | undefined };

/** Fuente de herramientas del asistente (el servidor MCP del proyecto, o un doble en los tests). */
export interface ToolProvider {
  listTools(options?: ToolCallOptions): Promise<ToolInfo[]>;
  /** Devuelve el texto del resultado. Un error de la herramienta se lanza como excepción. */
  callTool(name: string, args: Record<string, unknown>, options?: ToolCallOptions): Promise<string>;
}

export function toToolDefinition(tool: ToolInfo): ToolDefinition {
  return { name: tool.name, description: tool.description, parameters: tool.inputSchema };
}
