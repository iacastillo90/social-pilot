import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createLLMService,
  normalizeOllamaToolCalls,
  normalizeOpenAIToolCalls,
  toOpenAIMessages,
} from "../src/llm/index.js";
import { Conversation } from "../src/conversation.js";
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

    const conversation = new Conversation(llm.systemPrompt());
    conversation.addUser("¿Qué hay pendiente?");
    const first = await llm.complete(conversation.messages());
    expect(first.toolCalls).toEqual([
      { id: "call_1", name: "list_pending", arguments: { limit: 1 } },
    ]);

    conversation.addAssistant(first);
    conversation.addToolResult(first.toolCalls![0]!, "2 pendientes");
    await expect(llm.complete(conversation.messages())).resolves.toEqual({ content: "Hay 2 pendientes." });

    const secondMessages = bodies[1]?.messages as Array<Record<string, unknown>>;
    expect(secondMessages).toContainEqual({
      role: "tool",
      tool_call_id: "call_1",
      content: "2 pendientes",
    });
    expect(bodies[1]?.tool_choice).toBe("auto");
  });

  it("aborts the provider request when the turn is cancelled", async () => {
    let received = false;
    server = createServer(() => {
      received = true; // Nunca responde: solo el abort puede terminar la llamada.
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    const errors: Error[] = [];
    const llm = createLLMService({
      config: { provider: "openai", model: "m", baseUrl: `http://127.0.0.1:${port}/v1` },
      onError: (error) => errors.push(error),
    });

    const controller = new AbortController();
    const pending = llm.complete([{ role: "user", content: "hola" }], { signal: controller.signal });
    await vi.waitFor(() => expect(received).toBe(true));
    controller.abort();

    await expect(pending).rejects.toThrow(/abort/i);
    expect(errors).toEqual([]);
    server.closeAllConnections();
  });
});
