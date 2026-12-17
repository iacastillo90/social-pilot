import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Assistant, ConversationRepository, type ChatRequest, type ChatResult, type LlmClient, type ToolProvider } from "../src/index.js";

/** LLM de juguete: si ve device_set_volume lo llama una vez y después responde con el resultado. */
function volumeLlm(): Pick<LlmClient, "chat" | "stream"> & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  const answer = (request: ChatRequest): ChatResult => {
    requests.push({ ...request, messages: [...request.messages] });
    const toolResult = [...request.messages].reverse().find((m) => m.role === "tool")?.content;
    if (toolResult === undefined && request.tools?.some((t) => t.name === "device_set_volume")) {
      return { model: "fake", content: "", toolCalls: [{ id: "v1", name: "device_set_volume", arguments: { level: 30 } }] };
    }
    return { model: "fake", content: toolResult ? `Listo: ${toolResult}` : "No puedo.", toolCalls: [] };
  };
  return {
    requests,
    chat: async (request) => answer(request),
    stream: async function* (request) {
      yield { type: "done", result: answer(request) };
    },
  };
}

const volumeTool = {
  name: "device_set_volume",
  description: "Volumen del parlante del equipo.",
  inputSchema: { type: "object", properties: { level: { type: "integer" } }, required: ["level"] },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

describe("herramientas del turno (las del equipo de voz)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "assistant-extra-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("el modelo las ve y la llamada va al equipo, no al servidor MCP", async () => {
    const base: ToolProvider = { listTools: vi.fn(async () => []), callTool: vi.fn(async () => "mcp") };
    const device: ToolProvider = { listTools: vi.fn(async () => [volumeTool]), callTool: vi.fn(async () => "volumen 30") };
    const llm = volumeLlm();
    const assistant = new Assistant({ llm, tools: base, repository: new ConversationRepository({ storageDir: dir }) });

    const reply = await assistant.respond({ channel: "voice", text: "Bajá el volumen", extraTools: device });
    expect(reply.text).toBe("Listo: volumen 30");
    expect(device.callTool).toHaveBeenCalledWith("device_set_volume", { level: 30 }, expect.anything());
    expect(base.callTool).not.toHaveBeenCalled();

    // Sin el equipo, el modelo no las ve.
    const plain = await assistant.respond({ channel: "chat", text: "Bajá el volumen" });
    expect(plain.text).toBe("No puedo.");
  });

  it("no tapan una herramienta del servidor con el mismo nombre", async () => {
    const base: ToolProvider = { listTools: vi.fn(async () => [volumeTool]), callTool: vi.fn(async () => "del servidor") };
    const device: ToolProvider = { listTools: vi.fn(async () => [volumeTool]), callTool: vi.fn(async () => "del equipo") };
    const llm = volumeLlm();
    const assistant = new Assistant({ llm, tools: base, repository: new ConversationRepository({ storageDir: dir }) });

    const reply = await assistant.respond({ channel: "voice", text: "Bajá el volumen", extraTools: device });
    expect(reply.text).toBe("Listo: del servidor");
    expect(device.callTool).not.toHaveBeenCalled();
    expect(llm.requests[0]?.tools?.filter((t) => t.name === "device_set_volume")).toHaveLength(1);
  });

  it("si el equipo no puede listar sus herramientas, el turno sigue sin ellas", async () => {
    const base: ToolProvider = { listTools: vi.fn(async () => []), callTool: vi.fn(async () => "") };
    const device: ToolProvider = { listTools: vi.fn(async () => Promise.reject(new Error("caído"))), callTool: vi.fn(async () => "") };
    const assistant = new Assistant({ llm: volumeLlm(), tools: base, repository: new ConversationRepository({ storageDir: dir }) });
    const reply = await assistant.respond({ channel: "voice", text: "Hola", extraTools: device });
    expect(reply.text).toBe("No puedo.");
  });
});
