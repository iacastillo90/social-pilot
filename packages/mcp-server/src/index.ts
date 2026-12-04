import { NotImplementedError } from "@linkedin-assistant/core";

export { TOOL_CONTRACTS, type ToolContractName } from "./tools/contracts.js";

export const MCP_SERVER_NAME = "linkedin-assistant";

export function createMcpServer(): never {
  throw new NotImplementedError("MCP server");
}
