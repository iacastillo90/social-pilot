import { describe, expect, it } from "vitest";

import { Conversation, createToolPolicy, readConfirmation, titleFrom, type ConversationRecord } from "../src/index.js";

const record = (): ConversationRecord => ({
  id: "conv-0001",
  channel: "chat",
  title: "",
  createdAt: "2026-12-16T10:00:00.000Z",
  updatedAt: "2026-12-16T10:00:00.000Z",
  messages: [],
});

describe("Conversation", () => {
  it("builds the context with the system prompt and names the conversation after its first message", () => {
    const conversation = new Conversation(record());
    conversation.addUser("Agendame el dentista el jueves");
    conversation.addAssistant({ content: "Listo", toolCalls: [] });

    expect(conversation.context("sys")).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "Agendame el dentista el jueves" },
      { role: "assistant", content: "Listo" },
    ]);
    expect(conversation.toRecord().title).toBe("Agendame el dentista el jueves");
  });

  it("cuts context and storage at whole turns, so a tool result never loses its call", () => {
    const conversation = new Conversation(record(), { contextMessages: 4, storedMessages: 8 });
    for (let turn = 0; turn < 6; turn += 1) {
      conversation.addUser(`u${turn}`);
      conversation.addAssistant({ content: "", toolCalls: [{ id: `c${turn}`, name: "t", arguments: {} }] });
      conversation.addToolResult({ id: `c${turn}`, name: "t", arguments: {} }, "r");
      conversation.addAssistant({ content: `a${turn}`, toolCalls: [] });
    }

    const context = conversation.context("s").slice(1);
    expect(context).toHaveLength(4);
    expect(context[0]).toEqual({ role: "user", content: "u5" });
    expect(conversation.messages().length).toBeLessThanOrEqual(8);
    expect(conversation.messages()[0]?.role).toBe("user");
  });

  it("restores messages, title and pending confirmation from a snapshot", () => {
    const conversation = new Conversation(record());
    const before = conversation.snapshot();
    conversation.addUser("hola");
    conversation.setPendingConfirmation({ call: { id: "c", name: "t", arguments: {} }, requestedAt: "x" });
    conversation.restore(before);

    expect(conversation.messages()).toEqual([]);
    expect(conversation.pendingConfirmation).toBeUndefined();
    expect(conversation.toRecord().title).toBe("");
  });

  it("rejects limits that could not hold a turn", () => {
    expect(() => new Conversation(record(), { contextMessages: 1 })).toThrow(/contextMessages/);
    expect(() => new Conversation(record(), { contextMessages: 10, storedMessages: 5 })).toThrow(/storedMessages/);
  });

  it("shortens long titles", () => {
    expect(titleFrom("a ".repeat(80))).toHaveLength(60);
  });
});

describe("tool policy", () => {
  it("asks for confirmation before publishing and trusts the MCP hints otherwise", () => {
    const policy = createToolPolicy();
    expect(policy.decide({ name: "linkedin_execute_approved" })).toBe("confirm");
    expect(policy.decide({ name: "linkedin_draft_post" })).toBe("allow");
    expect(policy.decide({ name: "notes_delete", annotations: { destructiveHint: true } })).toBe("confirm");
    expect(createToolPolicy({ linkedin_draft_post: "deny" }).decide({ name: "linkedin_draft_post" })).toBe("deny");
  });

  it.each([
    ["Sí", "approve"],
    ["dale, de una", "approve"],
    ["OK, confirmo.", "approve"],
    ["no", "reject"],
    ["No, cancelalo", "reject"],
    ["mejor no", "reject"],
    ["sí, pero mañana a las 9", null],
    ["no sé", null],
    ["publicá el otro", null],
    ["", null],
  ])("reads %j as %s", (text, expected) => {
    expect(readConfirmation(text)).toBe(expected);
  });
});
