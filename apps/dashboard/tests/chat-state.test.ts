import { describe, expect, it } from "vitest";

import type { ChatEvent, VoiceServerMessage } from "../src/api";
import { applyChatEvent, applyVoiceMessage, EMPTY_CHAT, startTurn, toolLabel, type ChatState } from "../src/chat-state";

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

  it("guarda el borrador de WhatsApp que quedó listo", () => {
    const state = run(startTurn(EMPTY_CHAT, "escríbele a Juan"), [
      { type: "tool_call", id: "c1", tool: "whatsapp_prepare_message", args: {} },
      { type: "tool_result", id: "c1", tool: "whatsapp_prepare_message", result: '{"draftId":"d1","status":"ready"}' },
    ]);
    expect(state.draft?.tools).toEqual([{ id: "c1", name: "whatsapp_prepare_message", status: "ok", draftId: "d1" }]);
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

describe("voice messages in the chat", () => {
  it("shows a spoken turn: transcript, streamed answer, tools and close", () => {
    let s = EMPTY_CHAT;
    const steps: VoiceServerMessage[] = [
      { type: "state", state: "listening" },
      { type: "state", state: "thinking" },
      { type: "transcription", text: "¿Qué tengo pendiente?", confidence: 0.9 },
      { type: "conversation", id: "conv_voice_1" },
      { type: "tool", id: "t1", name: "linkedin_list_pending_actions", status: "running" },
      { type: "tool", id: "t1", name: "linkedin_list_pending_actions", status: "ok" },
      { type: "response_delta", text: "Tienes " },
      { type: "response_delta", text: "un borrador." },
      { type: "state", state: "speaking" },
      { type: "response_text", text: "Tienes un borrador." },
    ];
    for (const m of steps) s = applyVoiceMessage(s, m);
    expect(s.conversationId).toBe("conv_voice_1");
    expect(s.draft).toMatchObject({ content: "Tienes un borrador.", tools: [{ id: "t1", status: "ok" }] });

    s = applyVoiceMessage(s, { type: "state", state: "listening" });
    expect(s.draft).toBeNull();
    expect(s.messages).toEqual([
      { role: "user", content: "¿Qué tengo pendiente?" },
      { role: "assistant", content: "Tienes un borrador.", tools: [{ id: "t1", name: "linkedin_list_pending_actions", status: "ok" }] },
    ]);
  });

  it("drops a turn that was only noise and keeps confirmations for the buttons", () => {
    let s = applyVoiceMessage(EMPTY_CHAT, { type: "state", state: "thinking" });
    s = applyVoiceMessage(s, { type: "transcription", text: "", confidence: 0.9 });
    expect(s.draft).toBeNull();
    s = applyVoiceMessage(s, { type: "state", state: "listening" });
    expect(s.messages).toEqual([]);

    const now = new Date("2026-12-16T10:00:00Z");
    s = applyVoiceMessage(s, { type: "confirmation_required", tool: "linkedin_execute_approved", args: { actionId: "a1" } }, now);
    expect(s.pending).toEqual({ tool: "linkedin_execute_approved", args: { actionId: "a1" }, requestedAt: now.toISOString() });
    s = applyVoiceMessage(s, { type: "state", state: "thinking" });
    expect(s.pending).toBeNull();
  });

  it("keeps an unanswered phrase and joins it with its continuation", () => {
    let s = applyVoiceMessage(EMPTY_CHAT, { type: "state", state: "thinking" });
    s = applyVoiceMessage(s, { type: "transcription", text: "Agenda una reunión", confidence: 0.9 });
    s = applyVoiceMessage(s, { type: "response_delta", text: "¿A qué" });
    s = applyVoiceMessage(s, { type: "transcription", text: "Agenda una reunión a las diez", confidence: 0.9, continued: true });
    expect(s.messages).toEqual([{ role: "user", content: "Agenda una reunión a las diez" }]);
    expect(s.draft?.content).toBe("");

    s = applyVoiceMessage(s, { type: "error", code: "PROCESSING_ERROR", message: "caído" });
    s = applyVoiceMessage(s, { type: "state", state: "listening" });
    expect(s.messages).toHaveLength(1);
    expect(s.error).toBe("caído");
  });

  it("closes an answer that was not spoken yet when another phrase arrives", () => {
    let s = applyVoiceMessage(EMPTY_CHAT, { type: "state", state: "thinking" });
    s = applyVoiceMessage(s, { type: "transcription", text: "hola", confidence: 0.9 });
    s = applyVoiceMessage(s, { type: "response_text", text: "¡Hola!" });
    s = applyVoiceMessage(s, { type: "transcription", text: "¿qué hora es?", confidence: 0.9 });
    expect(s.messages.map((m) => m.content)).toEqual(["hola", "¡Hola!", "¿qué hora es?"]);
    expect(s.draft?.content).toBe("");
  });
});
