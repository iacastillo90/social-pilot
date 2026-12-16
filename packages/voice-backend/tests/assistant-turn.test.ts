import { describe, expect, it } from "vitest";

import { runAssistantTurn, type CallToolFn, type CompleteFn } from "../src/assistant-turn.js";
import { Conversation, ConversationStore } from "../src/conversation.js";
import type { LLMMessage, LLMResponse } from "../src/types.js";

/** LLM falso: devuelve las respuestas en orden y guarda lo que recibió. */
function scriptedLlm(responses: LLMResponse[]): { complete: CompleteFn; calls: LLMMessage[][] } {
  const calls: LLMMessage[][] = [];
  const queue = [...responses];
  return {
    calls,
    complete: async (messages) => {
      calls.push([...messages]);
      const next = queue.shift();
      if (!next) throw new Error("sin más respuestas");
      return next;
    },
  };
}

const toolCall = (id: string, name = "list_pending", args: Record<string, unknown> = {}): LLMResponse => ({
  content: "",
  toolCalls: [{ id, name, arguments: args }],
});

describe("Conversation", () => {
  it("keeps the system prompt and stores a response with text and tool calls as one message", () => {
    const conversation = new Conversation("sistema");
    conversation.addUser("hola");
    conversation.addAssistant({ content: "voy a mirar", toolCalls: [{ id: "c1", name: "t", arguments: {} }] });
    conversation.addToolResult({ id: "c1", name: "t", arguments: {} }, "ok");

    expect(conversation.messages()).toEqual([
      { role: "system", content: "sistema" },
      { role: "user", content: "hola" },
      { role: "assistant", content: "voy a mirar", toolCalls: [{ id: "c1", name: "t", arguments: {} }] },
      { role: "tool", content: "ok", toolCallId: "c1", toolName: "t" },
    ]);
  });

  it("trims whole turns so a tool result never loses its call", () => {
    const conversation = new Conversation("s", { maxMessages: 4 });
    for (let turn = 0; turn < 5; turn += 1) {
      conversation.addUser(`u${turn}`);
      conversation.addAssistant({ content: "", toolCalls: [{ id: `c${turn}`, name: "t", arguments: {} }] });
      conversation.addToolResult({ id: `c${turn}`, name: "t", arguments: {} }, "r");
      conversation.addAssistant({ content: `a${turn}` });
    }

    const history = conversation.messages().slice(1);
    expect(history.length).toBeLessThanOrEqual(4);
    expect(history[0]).toEqual({ role: "user", content: "u4" });
    expect(conversation.messages()[0]).toEqual({ role: "system", content: "s" });
  });

  it("rejects limits that could not hold a turn", () => {
    expect(() => new Conversation("s", { maxMessages: 1 })).toThrow(/maxMessages/);
  });
});

describe("ConversationStore", () => {
  it("keeps conversations apart and forgets them on end", () => {
    const store = new ConversationStore({ systemPrompt: () => "s" });
    store.get("a").addUser("de a");
    store.get("b").addUser("de b");

    expect(store.get("a").messages().map((m) => m.content)).toEqual(["s", "de a"]);
    expect(store.get("b").messages().map((m) => m.content)).toEqual(["s", "de b"]);

    expect(store.end("a")).toBe(true);
    expect(store.has("a")).toBe(false);
    expect(store.get("a").size()).toBe(0);
  });

  it("drops the least recently used conversation past the limit", () => {
    const store = new ConversationStore({ systemPrompt: () => "s", maxConversations: 2 });
    store.get("a");
    store.get("b");
    store.get("a");
    store.get("c");

    expect(store.has("a")).toBe(true);
    expect(store.has("b")).toBe(false);
    expect(store.size()).toBe(2);
  });
});

describe("runAssistantTurn", () => {
  it("chains tool calls and feeds each result back to the model", async () => {
    const llm = scriptedLlm([
      toolCall("c1", "list_pending", { limit: 1 }),
      toolCall("c2", "get_quota"),
      { content: "Tenés 2 pendientes y cupo libre." },
    ]);
    const tools: string[] = [];
    const callTool: CallToolFn = async (name) => {
      tools.push(name);
      return name === "list_pending" ? "2 pendientes" : "cupo libre";
    };
    const conversation = new Conversation("s");

    const answer = await runAssistantTurn({ conversation, userText: "¿cómo estoy?", complete: llm.complete, callTool });

    expect(answer).toBe("Tenés 2 pendientes y cupo libre.");
    expect(tools).toEqual(["list_pending", "get_quota"]);
    expect(llm.calls[2]).toContainEqual({ role: "tool", content: "cupo libre", toolCallId: "c2", toolName: "get_quota" });
  });

  it("reports a failing tool to the model instead of aborting the turn", async () => {
    const llm = scriptedLlm([toolCall("c1"), { content: "No pude leer la cola." }]);
    const events: string[] = [];

    const answer = await runAssistantTurn({
      conversation: new Conversation("s"),
      userText: "pendientes",
      complete: llm.complete,
      callTool: async () => {
        throw new Error("MCP caído");
      },
      onEvent: (event) => events.push(event.type),
    });

    expect(answer).toBe("No pude leer la cola.");
    expect(events).toEqual(["tool_call", "tool_error"]);
    expect(llm.calls[1]?.at(-1)).toEqual({
      role: "tool",
      content: JSON.stringify({ error: "MCP caído" }),
      toolCallId: "c1",
      toolName: "list_pending",
    });
  });

  it("stops after the round limit and leaves the conversation as it was", async () => {
    const llm = scriptedLlm(Array.from({ length: 10 }, (_, i) => toolCall(`c${i}`)));
    const conversation = new Conversation("s");

    await expect(
      runAssistantTurn({ conversation, userText: "loop", complete: llm.complete, callTool: async () => "x", maxToolRounds: 2 }),
    ).rejects.toThrow(/demasiadas llamadas/);
    expect(llm.calls).toHaveLength(3);
    expect(conversation.size()).toBe(0);
  });

  it("cancels while a tool runs and rolls back the half-finished turn", async () => {
    const controller = new AbortController();
    const llm = scriptedLlm([toolCall("c1"), { content: "no debería llegar" }]);
    const conversation = new Conversation("s");
    conversation.addUser("turno anterior");
    conversation.addAssistant({ content: "respuesta anterior" });

    const callTool: CallToolFn = (_name, _args, { signal }) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        controller.abort();
      });

    await expect(
      runAssistantTurn({ conversation, userText: "nuevo", complete: llm.complete, callTool, signal: controller.signal }),
    ).rejects.toThrow();
    expect(llm.calls).toHaveLength(1);
    expect(conversation.messages().map((m) => m.content)).toEqual(["s", "turno anterior", "respuesta anterior"]);
  });

  it("does not start when the turn was already cancelled", async () => {
    const llm = scriptedLlm([{ content: "x" }]);
    const controller = new AbortController();
    controller.abort();

    await expect(
      runAssistantTurn({
        conversation: new Conversation("s"),
        userText: "hola",
        complete: llm.complete,
        callTool: async () => "",
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(llm.calls).toHaveLength(0);
  });

  it("runs two conversations at the same time without mixing them", async () => {
    const store = new ConversationStore({ systemPrompt: () => "s" });
    const echo: CompleteFn = async (messages) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { content: `eco: ${messages.at(-1)?.content ?? ""}` };
    };

    const [a, b] = await Promise.all([
      runAssistantTurn({ conversation: store.get("a"), userText: "soy A", complete: echo, callTool: async () => "" }),
      runAssistantTurn({ conversation: store.get("b"), userText: "soy B", complete: echo, callTool: async () => "" }),
    ]);

    expect([a, b]).toEqual(["eco: soy A", "eco: soy B"]);
    expect(store.get("a").messages().map((m) => m.content)).toEqual(["s", "soy A", "eco: soy A"]);
    expect(store.get("b").messages().map((m) => m.content)).toEqual(["s", "soy B", "eco: soy B"]);
  });
});
