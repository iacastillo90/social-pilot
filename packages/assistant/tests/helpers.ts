import type { ChatRequest, ChatResult, ChatStreamEvent, LlmClient, ToolCall } from "../src/index.js";

export type ScriptedLlm = Pick<LlmClient, "chat" | "stream"> & { requests: ChatRequest[] };

/** LLM falso: devuelve las respuestas en orden y guarda lo que recibió. */
export function scriptedLlm(responses: Array<Partial<ChatResult>>): ScriptedLlm {
  const queue = [...responses];
  const requests: ChatRequest[] = [];
  const next = (request: ChatRequest): ChatResult => {
    requests.push({ ...request, messages: [...request.messages] });
    request.signal?.throwIfAborted();
    const response = queue.shift();
    if (!response) throw new Error("sin más respuestas");
    return { content: "", toolCalls: [], model: "fake", ...response };
  };
  return {
    requests,
    chat: async (request) => next(request),
    stream: async function* (request): AsyncGenerator<ChatStreamEvent> {
      const result = next(request);
      for (const word of result.content.split(/(?<= )/)) if (word) yield { type: "text", delta: word };
      for (const call of result.toolCalls) yield { type: "tool_call", call };
      yield { type: "done", result };
    },
  };
}

export const call = (id: string, name = "list_pending", args: Record<string, unknown> = {}): ToolCall => ({
  id,
  name,
  arguments: args,
});
