import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createCredentialsStore, type CredentialsStore } from "@social-pilot/core";

import {
  LlmError,
  createLlmClient,
  normalizeOpenAiToolCalls,
  readSse,
  toAnthropicMessages,
  toOpenAiMessages,
  type ChatMessage,
  type ChatStreamEvent,
} from "../src/index.js";

const history: ChatMessage[] = [
  { role: "system", content: "sys" },
  { role: "user", content: "¿cuántos pendientes?" },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "quota", arguments: { a: 1 } }] },
  { role: "tool", content: "ok", toolCallId: "c1", toolName: "quota" },
  { role: "tool", content: "ok2", toolCallId: "c2", toolName: "other" },
];

function sse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

async function collect(events: AsyncIterable<ChatStreamEvent>): Promise<ChatStreamEvent[]> {
  const out: ChatStreamEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

describe("protocol translation", () => {
  it("serializes tool calls and results for OpenAI", () => {
    expect(toOpenAiMessages(history)).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "¿cuántos pendientes?" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "c1", type: "function", function: { name: "quota", arguments: '{"a":1}' } }],
      },
      { role: "tool", tool_call_id: "c1", content: "ok" },
      { role: "tool", tool_call_id: "c2", content: "ok2" },
    ]);
  });

  it("sends photos in the format of each protocol", () => {
    const messages: ChatMessage[] = [{ role: "user", content: "¿Qué es?", photo: true, images: [{ mime: "image/jpeg", data: "/9j/AAAA" }] }];
    expect(toOpenAiMessages(messages)).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "¿Qué es?" },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/AAAA" } },
        ],
      },
    ]);
    expect(toAnthropicMessages(messages)).toEqual([
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "/9j/AAAA" } },
          { type: "text", text: "¿Qué es?" },
        ],
      },
    ]);
  });

  it("groups consecutive tool results into one user message for Anthropic", () => {
    expect(toAnthropicMessages(history)).toEqual([
      { role: "user", content: "¿cuántos pendientes?" },
      { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "quota", input: { a: 1 } }] },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "c1", content: "ok" },
          { type: "tool_result", tool_use_id: "c2", content: "ok2" },
        ],
      },
    ]);
  });

  it("parses string arguments and drops nameless calls", () => {
    const calls = normalizeOpenAiToolCalls([
      { id: "c1", function: { name: "t", arguments: '{"x":2}' } },
      { function: { name: "u", arguments: "no es json" } },
      { id: "c3", function: { arguments: "{}" } },
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({ id: "c1", name: "t", arguments: { x: 2 } });
    expect(calls[1]).toMatchObject({ name: "u", arguments: {} });
    expect(calls[1]?.id).toMatch(/^call_/);
  });
});

describe("readSse", () => {
  it("joins events split across chunks and skips comments", async () => {
    const res = sse([": keep-alive\n\nda", 'ta: {"a":1}\r\n\r\nevent: x\ndata: 2\n', "\n"]);
    const events = [];
    for await (const event of readSse(res.body!)) events.push(event);
    expect(events).toEqual([
      { event: "message", data: '{"a":1}' },
      { event: "x", data: "2" },
    ]);
  });
});

describe("createLlmClient", () => {
  let dir: string;
  let credentials: CredentialsStore;
  const seen: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "assistant-llm-"));
    credentials = createCredentialsStore(dir, "test-key");
    seen.length = 0;
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  function client(respond: () => Response) {
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push({
        url,
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
        headers: init.headers as Record<string, string>,
      });
      return respond();
    }) as unknown as typeof fetch;
    return createLlmClient({ credentials, fetchFn, env: {} });
  }

  it("asks for configuration when no assistant is set up", async () => {
    await expect(client(() => new Response("{}")).chat({ messages: history })).rejects.toBeInstanceOf(LlmError);
  });

  it("sends tools to an OpenAI-compatible provider and reads tool calls", async () => {
    await credentials.updateLlm({ provider: "openai", model: "gpt-test", apiKey: "sk-test" });
    const llm = client(() =>
      Response.json({
        model: "gpt-test-1",
        choices: [{ message: { content: null, tool_calls: [{ id: "c9", function: { name: "quota", arguments: "{}" } }] } }],
      }),
    );

    const result = await llm.chat({
      messages: history.slice(0, 2),
      tools: [{ name: "quota", description: "Cupos", parameters: { type: "object" } }],
    });

    expect(result).toEqual({ content: "", toolCalls: [{ id: "c9", name: "quota", arguments: {} }], model: "gpt-test-1" });
    expect(seen[0]?.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(seen[0]?.headers.Authorization).toBe("Bearer sk-test");
    expect(seen[0]?.body.tools).toEqual([
      { type: "function", function: { name: "quota", description: "Cupos", parameters: { type: "object" } } },
    ]);
  });

  it("uses the Anthropic messages API with the system prompt apart", async () => {
    await credentials.updateLlm({ provider: "anthropic", model: "claude-test", apiKey: "sk-ant" });
    const llm = client(() => Response.json({ model: "claude-test", content: [{ type: "text", text: "Hola" }] }));

    const reply = await llm.complete({ system: "sé breve", prompt: "hola" });

    expect(reply).toEqual({ text: "Hola", model: "claude-test" });
    expect(seen[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(seen[0]?.headers["x-api-key"]).toBe("sk-ant");
    expect(seen[0]?.body).toMatchObject({ system: "sé breve", messages: [{ role: "user", content: "hola" }] });
  });

  it("streams OpenAI text and assembles fragmented tool calls", async () => {
    await credentials.updateLlm({ provider: "openai", model: "gpt-test", apiKey: "sk-test" });
    const chunk = (delta: unknown) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
    const llm = client(() =>
      sse([
        chunk({ content: "Mirando " }),
        chunk({ content: "la cola." }),
        chunk({ tool_calls: [{ index: 0, id: "c1", function: { name: "list_pending", arguments: '{"li' } }] }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: 'mit":3}' } }] }),
        "data: [DONE]\n\n",
      ]),
    );

    const events = await collect(llm.stream({ messages: history.slice(0, 2) }));

    expect(seen[0]?.body.stream).toBe(true);
    expect(events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta)).toEqual(["Mirando ", "la cola."]);
    expect(events.at(-1)).toEqual({
      type: "done",
      result: {
        content: "Mirando la cola.",
        toolCalls: [{ id: "c1", name: "list_pending", arguments: { limit: 3 } }],
        model: "gpt-test",
      },
    });
  });

  it("streams Anthropic text and tool_use blocks", async () => {
    await credentials.updateLlm({ provider: "anthropic", model: "claude-test", apiKey: "sk-ant" });
    const event = (type: string, data: Record<string, unknown>) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const llm = client(() =>
      sse([
        event("message_start", { message: { model: "claude-x" } }),
        event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
        event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Ya " } }),
        event("content_block_stop", { index: 0 }),
        event("content_block_start", { index: 1, content_block: { type: "tool_use", id: "tu1", name: "quota" } }),
        event("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: '{"n":' } }),
        event("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: "1}" } }),
        event("content_block_stop", { index: 1 }),
        event("message_stop", {}),
      ]),
    );

    const events = await collect(llm.stream({ messages: history.slice(0, 2) }));

    expect(events).toEqual([
      { type: "text", delta: "Ya " },
      { type: "tool_call", call: { id: "tu1", name: "quota", arguments: { n: 1 } } },
      { type: "done", result: { content: "Ya", toolCalls: [{ id: "tu1", name: "quota", arguments: { n: 1 } }], model: "claude-x" } },
    ]);
  });

  it("rejects with the caller's abort reason and never leaks the key in errors", async () => {
    await credentials.updateLlm({ provider: "openai", model: "gpt-test", apiKey: "sk-secret" });
    const failing = client(() => Response.json({ error: { message: "bad model" } }, { status: 404 }));
    await expect(failing.chat({ messages: history })).rejects.toThrow(/404: bad model/);
    await expect(failing.chat({ messages: history })).rejects.not.toThrow(/sk-secret/);
    await expect(failing.chat({ messages: history })).rejects.not.toThrow(/fotos/);
    // Con una foto, un rechazo así suele ser un modelo que solo lee texto: se dice qué cambiar.
    const withPhoto: ChatMessage[] = [{ role: "user", content: "¿Qué es?", photo: true, images: [{ mime: "image/jpeg", data: "/9j/AAAA" }] }];
    await expect(failing.chat({ messages: withPhoto })).rejects.toThrow(/no acepte fotos/);

    const controller = new AbortController();
    controller.abort(new Error("barge-in"));
    const fetchAborting = createLlmClient({
      credentials,
      env: {},
      fetchFn: (async (_url: string, init: RequestInit) => {
        init.signal?.throwIfAborted();
        return Response.json({});
      }) as unknown as typeof fetch,
    });
    await expect(fetchAborting.chat({ messages: history, signal: controller.signal })).rejects.toThrow("barge-in");
  });

  describe("FreeLLMAPI con una persona esperando", () => {
    const answer = () => sse(['data: {"model":"rapido","choices":[{"delta":{"content":"Hola"}}]}\n\n', "data: [DONE]\n\n"]);
    const models = () => seen.map((request) => request.body.model);
    const request = { messages: history.slice(0, 2) };

    it("pide la ruta rápida en vez de auto, solo en streaming", async () => {
      await credentials.updateLlm({ provider: "freellmapi", model: "auto", apiKey: "freellmapi-x" });
      const llm = client(answer);
      await collect(llm.stream(request));
      expect(seen[0]?.headers["X-FreeLLM-Task-Type"]).toBe("chat");
      await client(() => Response.json({ choices: [{ message: { content: "ok" } }] })).chat(request);
      expect(models()).toEqual(["auto:fast", "auto"]);
    });

    it("respeta el modelo elegido y no toca a otros proveedores", async () => {
      await credentials.updateLlm({ provider: "freellmapi", model: "auto:smart", apiKey: "freellmapi-x" });
      await collect(client(answer).stream(request));
      await credentials.updateLlm({ provider: "openai", model: "auto", apiKey: "sk", baseUrl: "https://api.openai.com/v1" });
      await collect(client(answer).stream(request));
      expect(models()).toEqual(["auto:smart", "auto"]);
      expect(seen[1]?.headers).not.toHaveProperty("X-FreeLLM-Task-Type");
    });

    it("si esa versión no conoce auto:fast, sigue con auto y no lo vuelve a intentar", async () => {
      await credentials.updateLlm({ provider: "freellmapi", model: "auto", apiKey: "freellmapi-x" });
      const llm = client(() => (seen.at(-1)?.body.model === "auto:fast" ? Response.json({ error: "unknown model" }, { status: 400 }) : answer()));
      await collect(llm.stream(request));
      await collect(llm.stream(request));
      expect(models()).toEqual(["auto:fast", "auto", "auto"]);
    });

    it("no reintenta con auto si falló por otra cosa", async () => {
      await credentials.updateLlm({ provider: "freellmapi", model: "auto", apiKey: "freellmapi-x" });
      await expect(collect(client(() => Response.json({}, { status: 429 })).stream(request))).rejects.toThrow(/429/);
      expect(models()).toEqual(["auto:fast"]);
    });

    it("informa cuánto tardó y quién respondió, sin el texto", async () => {
      await credentials.updateLlm({ provider: "freellmapi", model: "auto", apiKey: "freellmapi-x" });
      const timings: unknown[] = [];
      const fetchFn = (async () => {
        const res = answer();
        res.headers.set("X-Routed-Via", "groq/rapido");
        return res;
      }) as unknown as typeof fetch;
      const llm = createLlmClient({ credentials, fetchFn, env: {}, onTiming: (timing) => timings.push(timing) });
      for await (const event of llm.stream(request)) if (event.type === "done") break;
      expect(timings).toEqual([
        {
          provider: "freellmapi",
          model: "auto:fast",
          answeredBy: "rapido",
          routedVia: "groq/rapido",
          firstMs: expect.any(Number),
          totalMs: expect.any(Number),
          tools: 0,
          requestChars: expect.any(Number),
        },
      ]);
    });
  });
});
