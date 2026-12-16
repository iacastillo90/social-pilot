import { describe, expect, it } from "vitest";

import type { ChatEvent } from "../src/api";
import { applyChatEvent, EMPTY_CHAT, startTurn, toolLabel, type ChatState } from "../src/chat-state";

function run(state: ChatState, events: ChatEvent[]): ChatState {
  return events.reduce((s, e) => applyChatEvent(s, e, new Date("2026-12-16T10:00:00Z")), state);
}

describe("chat state", () => {
  it("shows the user message at once and builds the answer from the stream", () => {
    const state = run(startTurn(EMPTY_CHAT, "Armame un post"), [
      { type: "conversation", id: "conv-123456" },
      { type: "tool_call", id: "c1", tool: "linkedin_draft_post", args: { text: "hola" } },
      { type: "tool_result", id: "c1", tool: "linkedin_draft_post", result: '{"actionId":"a1","status":"pending"}' },
      { type: "text", delta: "Listo, " },
      { type: "text", delta: "quedó en la cola." },
    ]);
    expect(state.conversationId).toBe("conv-123456");
    expect(state.messages).toEqual([{ role: "user", content: "Armame un post" }]);
    expect(state.draft).toEqual({
      role: "assistant",
      content: "Listo, quedó en la cola.",
      tools: [{ id: "c1", name: "linkedin_draft_post", status: "ok", actionId: "a1" }],
    });

    const done = applyChatEvent(state, { type: "done", text: "", conversation: {} as never });
    expect(done.draft).toBeNull();
    expect(done.messages).toHaveLength(2);
  });

  it("marks failed tools and keeps a pending confirmation until it is resolved", () => {
    let state = run(startTurn(EMPTY_CHAT, "Publicalo"), [
      { type: "tool_call", id: "c1", tool: "linkedin_get_quota_status", args: {} },
      { type: "tool_error", id: "c1", tool: "linkedin_get_quota_status", message: "boom" },
      { type: "tool_call", id: "c2", tool: "linkedin_execute_approved", args: { actionId: "a1" } },
      { type: "confirmation_required", id: "c2", tool: "linkedin_execute_approved", args: { actionId: "a1" } },
    ]);
    expect(state.draft?.tools?.map((t) => t.status)).toEqual(["error", "confirmation"]);
    expect(state.pending).toEqual({ tool: "linkedin_execute_approved", args: { actionId: "a1" }, requestedAt: "2026-12-16T10:00:00.000Z" });

    state = run(startTurn(state, ""), [{ type: "confirmation_resolved", tool: "linkedin_execute_approved", decision: "reject" }]);
    expect(state.pending).toBeNull();
  });

  it("drops the unfinished answer on error", () => {
    const state = run(startTurn(EMPTY_CHAT, "hola"), [
      { type: "text", delta: "a medias" },
      { type: "error", message: "LLM caído" },
    ]);
    expect(state.draft).toBeNull();
    expect(state.error).toBe("LLM caído");
  });

  it("labels known tools in Spanish and falls back to the name", () => {
    expect(toolLabel("linkedin_draft_post")).toBe("Preparé un borrador de publicación");
    expect(toolLabel("calendar_list")).toBe("calendar list");
  });
});
