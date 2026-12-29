import { parseToolArguments } from "./config.js";
import type { ChatMessage, ChatRequest, ChatResult, ChatStreamEvent, ToolCall, ToolDefinition } from "./types.js";
import type { SseEvent } from "./sse.js";

/** Protocolo `/chat/completions` (OpenAI, FreeLLMAPI, Gemini, OpenRouter, Ollama `/v1`). */

export function toOpenAiMessages(messages: readonly ChatMessage[]): unknown[] {
  return messages.map((message) => {
    switch (message.role) {
      case "tool":
        return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
      case "assistant":
        if (message.toolCalls && message.toolCalls.length > 0) {
          return {
            role: "assistant",
            content: message.content === "" ? null : message.content,
            tool_calls: message.toolCalls.map((call) => ({
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.arguments) },
            })),
          };
        }
        return { role: "assistant", content: message.content };
      case "user":
        if (message.images?.length) {
          return {
            role: "user",
            content: [
              { type: "text", text: message.content },
              ...message.images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.mime};base64,${image.data}` } })),
            ],
          };
        }
        return { role: "user", content: message.content };
      default:
        return { role: message.role, content: message.content };
    }
  });
}

function toOpenAiTools(tools: readonly ToolDefinition[]): unknown[] {
  return tools.map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

export function openAiBody(model: string, request: ChatRequest, stream: boolean): Record<string, unknown> {
  return {
    model,
    messages: toOpenAiMessages(request.messages),
    ...(request.tools && request.tools.length > 0 ? { tools: toOpenAiTools(request.tools) } : {}),
    ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(stream ? { stream: true } : {}),
  };
}

type RawToolCall = { index?: number; id?: string; function?: { name?: string; arguments?: unknown } };

function newCallId(): string {
  return `call_${crypto.randomUUID()}`;
}

export function normalizeOpenAiToolCalls(raw: RawToolCall[] | undefined): ToolCall[] {
  return (raw ?? [])
    .map((call) => ({
      id: call.id || newCallId(),
      name: call.function?.name ?? "",
      arguments: parseToolArguments(call.function?.arguments),
    }))
    .filter((call) => call.name !== "");
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part: unknown) =>
        part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
          ? (part as { text: string }).text
          : "",
      )
      .join("");
  }
  return "";
}

export function parseOpenAiResponse(data: Record<string, unknown>, fallbackModel: string): ChatResult {
  const choices = Array.isArray(data.choices) ? data.choices : [];
  const message = (choices[0] as { message?: { content?: unknown; tool_calls?: RawToolCall[] } } | undefined)?.message;
  return {
    content: contentText(message?.content).trim(),
    toolCalls: normalizeOpenAiToolCalls(message?.tool_calls),
    model: typeof data.model === "string" ? data.model : fallbackModel,
  };
}

/**
 * Convierte los eventos SSE de `/chat/completions` en eventos de chat. Las
 * llamadas a herramientas llegan en fragmentos por `index`; se emiten completas
 * al final, porque recién ahí los argumentos son JSON válido.
 */
export async function* openAiStreamEvents(events: AsyncIterable<SseEvent>, fallbackModel: string): AsyncGenerator<ChatStreamEvent> {
  let content = "";
  let model = fallbackModel;
  const partial = new Map<number, { id: string; name: string; args: string }>();

  for await (const event of events) {
    if (event.data === "[DONE]") break;
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(event.data) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (chunk.error) throw new Error(errorText(chunk.error));
    if (typeof chunk.model === "string" && chunk.model) model = chunk.model;
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    const delta = (choices[0] as { delta?: { content?: unknown; tool_calls?: RawToolCall[] } } | undefined)?.delta;
    if (!delta) continue;

    const text = contentText(delta.content);
    if (text) {
      content += text;
      yield { type: "text", delta: text };
    }
    for (const [position, fragment] of (delta.tool_calls ?? []).entries()) {
      const index = fragment.index ?? position;
      const current = partial.get(index) ?? { id: "", name: "", args: "" };
      if (fragment.id) current.id = fragment.id;
      if (fragment.function?.name && !current.name) current.name = fragment.function.name;
      const args = fragment.function?.arguments;
      if (typeof args === "string") current.args += args;
      else if (args && typeof args === "object") current.args = JSON.stringify(args);
      partial.set(index, current);
    }
  }

  const toolCalls: ToolCall[] = [...partial.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, call]) => ({ id: call.id || newCallId(), name: call.name, arguments: parseToolArguments(call.args) }))
    .filter((call) => call.name !== "");
  for (const call of toolCalls) yield { type: "tool_call", call };
  yield { type: "done", result: { content: content.trim(), toolCalls, model } };
}

function errorText(error: unknown): string {
  if (typeof error === "string") return error.slice(0, 200);
  if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string") {
    return (error as { message: string }).message.slice(0, 200);
  }
  return "El proveedor cortó la respuesta.";
}
