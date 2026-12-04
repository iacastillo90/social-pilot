import { NotImplementedError } from "@social-pilot/core";

export { TOOL_CONTRACTS, type ToolContractName } from "./tools/contracts.js";

export const MCP_SERVER_NAME = "social-pilot";

export function createMcpServer(): never {
  throw new NotImplementedError("MCP server");
}
