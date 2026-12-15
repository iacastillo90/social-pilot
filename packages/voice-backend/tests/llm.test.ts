import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import {
  createLLMService,
  normalizeOllamaToolCalls,
  normalizeOpenAIToolCalls,
  toOpenAIMessages,
} from "../src/llm/index.js";
import type { LLMMessage } from "../src/types.js";

function json(res: import("node:http").ServerResponse, payload: unknown): void {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

describe("tool call normalization", () => {
  it("reads OpenAI tool calls and parses string arguments", () => {
    expect(
      normalizeOpenAIToolCalls([
        { id: "call_1", type: "function", function: { name: "list_pending", arguments: '{"limit":1}' } },
      ]),
    ).toEqual([{ id: "call_1", name: "list_pending", arguments: { limit: 1 } }]);
  });

  it("reads Ollama tool calls without an id", () => {
    const calls = normalizeOllamaToolCalls([{ function: { name: "quota", arguments: {} } }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ name: "quota", arguments: {} });
    expect(calls[0]?.id).toMatch(/^call_/);
  });

  it("serializes tool results with tool_call_id for OpenAI", () => {
    const history: LLMMessage[] = [
      { role: "system", content: "sys" },
      { role: "assistant", content: "", toolCalls: [{ id: "call_1", name: "quota", arguments: {} }] },
      { role: "tool", content: "ok", toolCallId: "call_1", toolName: "quota" },
    ];

    expect(toOpenAIMessages(history)).toEqual([
      { role: "system", content: "sys" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call_1", type: "function", function: { name: "quota", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: "call_1", content: "ok" },
    ]);
  });
});

describe("LLMService with an OpenAI-compatible provider", () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server?.close(() => resolve()));
      server = undefined;
    }
  });

  it("runs a tool round-trip and feeds the result back", async () => {
    const bodies: Array<Record<string, unknown>> = [];

    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk: Buffer) => {
        raw += chunk.toString();
      });
      req.on("end", () => {
        const body = JSON.parse(raw) as Record<string, unknown>;
        bodies.push(body);

        if (bodies.length === 1) {
          json(res, {
            choices: [
              {
                message: {
                  content: "",
                  tool_calls: [
                    {
                      id: "call_1",
                      type: "function",
                      function: { name: "list_pending", arguments: '{"limit":1}' },
                    },
                  ],
                },
              },
            ],
          });
          return;
        }

        json(res, { choices: [{ message: { content: "Hay 2 pendientes." } }] });
      });
    });

    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    const llm = createLLMService({
      config: {
        provider: "openai",
        model: "test-model",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: "sk-test",
      },
      onError: (error) => {
        throw error;
      },
      tools: [{ name: "list_pending", description: "Lista pendientes", parameters: { type: "object" } }],
    });

    const first = await llm.chat("¿Qué hay pendiente?");
    expect(first.toolCalls).toEqual([
      { id: "call_1", name: "list_pending", arguments: { limit: 1 } },
    ]);

    llm.addToolResult("call_1", "2 pendientes");
    await expect(llm.chat()).resolves.toEqual({ content: "Hay 2 pendientes." });

    const secondMessages = bodies[1]?.messages as Array<Record<string, unknown>>;
    expect(secondMessages).toContainEqual({
      role: "tool",
      tool_call_id: "call_1",
      content: "2 pendientes",
    });
    expect(bodies[1]?.tool_choice).toBe("auto");
  });
});
