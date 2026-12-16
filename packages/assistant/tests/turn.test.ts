import { describe, expect, it, vi } from "vitest";

import { Conversation, runTurn, type ConversationRecord, type ToolDecision, type TurnEvent, type TurnInput } from "../src/index.js";
import { call, scriptedLlm, type ScriptedLlm } from "./helpers.js";

const record = (): ConversationRecord => ({
  id: "conv-0001",
  channel: "voice",
  title: "",
  createdAt: "2026-12-16T10:00:00.000Z",
  updatedAt: "2026-12-16T10:00:00.000Z",
  messages: [],
});

const TOOLS = [
  { name: "list_pending", description: "Pendientes", parameters: { type: "object" } },
  { name: "linkedin_execute_approved", description: "Publica lo aprobado", parameters: { type: "object" } },
];

function setup(llm: ScriptedLlm, overrides: Partial<TurnInput> = {}) {
  const conversation = new Conversation(record());
  const callTool = vi.fn(async (name: string) => `resultado de ${name}`);
  const events: TurnEvent[] = [];
  const decide = (name: string): ToolDecision => (name === "linkedin_execute_approved" ? "confirm" : "allow");
  const turn = (userText: string, extra: Partial<TurnInput> = {}) =>
    runTurn({
      conversation,
      systemPrompt: "sys",
      userText,
      llm,
      tools: TOOLS,
      decide,
      callTool,
      onEvent: (event) => events.push(event),
      ...overrides,
      ...extra,
    });
  return { conversation, callTool, events, turn };
}

describe("runTurn", () => {
  it("runs tools until the model answers and keeps one assistant message per round", async () => {
    const llm = scriptedLlm([{ content: "Miro.", toolCalls: [call("c1")] }, { content: "Tenés 2." }]);
    const { conversation, callTool, events, turn } = setup(llm);

    await expect(turn("¿pendientes?")).resolves.toBe("Tenés 2.");

    expect(callTool).toHaveBeenCalledWith("list_pending", {}, { signal: undefined });
    expect(conversation.messages().map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(events.map((e) => e.type)).toEqual(["tool_call", "tool_result"]);
    expect(llm.requests[1]?.messages[0]).toEqual({ role: "system", content: "sys" });
  });

  it("feeds tool errors back to the model instead of failing the turn", async () => {
    const llm = scriptedLlm([{ toolCalls: [call("c1")] }, { content: "No pude." }]);
    const { conversation, callTool, turn } = setup(llm);
    callTool.mockRejectedValueOnce(new Error("MCP caído"));

    await expect(turn("hola")).resolves.toBe("No pude.");
    expect(conversation.messages()[2]).toMatchObject({ role: "tool", content: '{"error":"MCP caído"}' });
  });

  it("refuses tools the model was not given", async () => {
    const llm = scriptedLlm([{ toolCalls: [call("c1", "rm_rf")] }, { content: "Ok." }]);
    const { callTool, turn } = setup(llm);
    await turn("hola");
    expect(callTool).not.toHaveBeenCalled();
  });

  it("rolls the conversation back when the turn is aborted or loops", async () => {
    const controller = new AbortController();
    const llm = scriptedLlm([{ toolCalls: [call("c1")] }]);
    const { conversation, callTool, turn } = setup(llm);
    callTool.mockImplementationOnce(async () => {
      controller.abort();
      return "tarde";
    });

    await expect(turn("hola", { signal: controller.signal })).rejects.toThrow();
    expect(conversation.messages()).toEqual([]);

    const looping = setup(scriptedLlm(Array.from({ length: 3 }, (_, i) => ({ toolCalls: [call(`c${i}`)] }))), { maxToolRounds: 2 });
    await expect(looping.turn("hola")).rejects.toThrow(/demasiadas/);
    expect(looping.conversation.messages()).toEqual([]);
  });

  it("streams text deltas when asked", async () => {
    const llm = scriptedLlm([{ content: "Hola che, todo bien." }]);
    const { events, turn } = setup(llm, { stream: true });
    await turn("hola");
    expect(events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("")).toBe("Hola che, todo bien.");
  });

  describe("confirmation", () => {
    it("never runs a confirm tool on the model's word, and runs it after the user's yes", async () => {
      const llm = scriptedLlm([
        { toolCalls: [call("c1", "linkedin_execute_approved", { id: "a1" })] },
        { content: "¿Publico la acción a1?" },
        { content: "Publicado." },
      ]);
      const { conversation, callTool, events, turn } = setup(llm);

      await expect(turn("publicá lo aprobado")).resolves.toBe("¿Publico la acción a1?");
      expect(callTool).not.toHaveBeenCalled();
      expect(conversation.pendingConfirmation?.call.arguments).toEqual({ id: "a1" });
      expect(events.at(-1)).toMatchObject({ type: "confirmation_required", tool: "linkedin_execute_approved" });

      await expect(turn("sí")).resolves.toBe("Publicado.");
      expect(callTool).toHaveBeenCalledWith("linkedin_execute_approved", { id: "a1" }, { signal: undefined });
      expect(conversation.pendingConfirmation).toBeUndefined();
      // El historial que ve el modelo es válido: llamada nueva + resultado.
      expect(llm.requests[2]?.messages.slice(-3).map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
    });

    it("drops the pending action on a no, on a new request and after it expires", async () => {
      const ask = { toolCalls: [call("c1", "linkedin_execute_approved")] };
      for (const [text, now] of [
        ["no", "2026-12-16T10:00:10.000Z"],
        ["mejor contame el clima", "2026-12-16T10:00:10.000Z"],
        ["sí", "2026-12-16T10:30:00.000Z"],
      ] as const) {
        const llm = scriptedLlm([ask, { content: "¿Confirmás?" }, { content: "Ok." }]);
        let at = "2026-12-16T10:00:00.000Z";
        const { conversation, callTool, turn } = setup(llm, { now: () => new Date(at) });
        await turn("publicá");
        at = now;
        await turn(text);
        expect(callTool).not.toHaveBeenCalled();
        expect(conversation.pendingConfirmation).toBeUndefined();
      }
    });

    it("accepts an explicit approval from a button", async () => {
      const llm = scriptedLlm([{ toolCalls: [call("c1", "linkedin_execute_approved")] }, { content: "¿Confirmás?" }, { content: "Hecho." }]);
      const { callTool, turn } = setup(llm);
      await turn("publicá");
      await turn("👍", { confirmation: "approve" });
      expect(callTool).toHaveBeenCalledTimes(1);
    });
  });
});
