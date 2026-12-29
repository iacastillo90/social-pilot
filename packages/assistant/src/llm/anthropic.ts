import { parseToolArguments } from "./config.js";
import type { ChatMessage, ChatRequest, ChatResult, ChatStreamEvent, ToolCall, ToolDefinition } from "./types.js";
import type { SseEvent } from "./sse.js";

/** Protocolo `/messages` de Anthropic. */

/** Anthropic exige `max_tokens`; para una charla alcanza y sobra. */
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 2_048;

export function anthropicSystem(messages: readonly ChatMessage[]): string {
  return messages
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n\n");
}

/**
 * Traduce el historial: el sistema va aparte, los resultados de herramientas
 * consecutivos se agrupan en un solo mensaje de usuario y las llamadas van como
 * bloques `tool_use` del asistente.
 */
export function toAnthropicMessages(messages: readonly ChatMessage[]): unknown[] {
  const out: unknown[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    if (message.role === "system") continue;

    if (message.role === "tool") {
      const results: unknown[] = [];
      let cursor = index;
      while (cursor < messages.length && messages[cursor]!.role === "tool") {
        const tool = messages[cursor] as Extract<ChatMessage, { role: "tool" }>;
        results.push({ type: "tool_result", tool_use_id: tool.toolCallId, content: tool.content });
        cursor += 1;
      }
      out.push({ role: "user", content: results });
      index = cursor - 1;
      continue;
    }

    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
      const blocks: unknown[] = [];
      if (message.content !== "") blocks.push({ type: "text", text: message.content });
      for (const call of message.toolCalls) {
        blocks.push({ type: "tool_use", id: call.id, name: call.name, input: call.arguments });
      }
      out.push({ role: "assistant", content: blocks });
      continue;
    }

    if (message.role === "user" && message.images?.length) {
      const images = message.images.map((image) => ({
        type: "image",
        source: { type: "base64", media_type: image.mime, data: image.data },
      }));
      out.push({ role: "user", content: [...images, { type: "text", text: message.content }] });
      continue;
    }

    out.push({ role: message.role, content: message.content });
  }
  return out;
}

function toAnthropicTools(tools: readonly ToolDefinition[]): unknown[] {
  return tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters }));
}

export function anthropicBody(model: string, request: ChatRequest, stream: boolean): Record<string, unknown> {
  const system = anthropicSystem(request.messages);
  return {
    model,
    max_tokens: request.maxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS,
    ...(system ? { system } : {}),
    messages: toAnthropicMessages(request.messages),
    ...(request.tools && request.tools.length > 0 ? { tools: toAnthropicTools(request.tools) } : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(stream ? { stream: true } : {}),
  };
}

type Block = { type?: unknown; text?: unknown; id?: unknown; name?: unknown; input?: unknown };

export function parseAnthropicResponse(data: Record<string, unknown>, fallbackModel: string): ChatResult {
  const blocks = (Array.isArray(data.content) ? data.content : []) as Block[];
  const text = blocks
    .map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join("");
  const toolCalls: ToolCall[] = blocks
    .filter((block) => block.type === "tool_use" && typeof block.name === "string" && block.name !== "")
    .map((block) => ({
      id: typeof block.id === "string" && block.id ? block.id : `toolu_${crypto.randomUUID()}`,
      name: block.name as string,
      arguments: parseToolArguments(block.input),
    }));
  return { content: text.trim(), toolCalls, model: typeof data.model === "string" ? data.model : fallbackModel };
}

/** Convierte los eventos SSE de `/messages` en eventos de chat. */
export async function* anthropicStreamEvents(events: AsyncIterable<SseEvent>, fallbackModel: string): AsyncGenerator<ChatStreamEvent> {
  let content = "";
  let model = fallbackModel;
  const blocks = new Map<number, { kind: "text" | "tool"; id: string; name: string; json: string }>();
  const toolCalls: ToolCall[] = [];

  for await (const event of events) {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(event.data) as Record<string, unknown>;
    } catch {
      continue;
    }
    switch (data.type) {
      case "message_start": {
        const message = data.message as { model?: unknown } | undefined;
        if (typeof message?.model === "string") model = message.model;
        break;
      }
      case "content_block_start": {
        const index = Number(data.index);
        const block = data.content_block as Block | undefined;
        if (block?.type === "tool_use") {
          blocks.set(index, {
            kind: "tool",
            id: typeof block.id === "string" ? block.id : `toolu_${crypto.randomUUID()}`,
            name: typeof block.name === "string" ? block.name : "",
            json: "",
          });
        } else {
          blocks.set(index, { kind: "text", id: "", name: "", json: "" });
        }
        break;
      }
      case "content_block_delta": {
        const delta = data.delta as { type?: unknown; text?: unknown; partial_json?: unknown } | undefined;
        if (delta?.type === "text_delta" && typeof delta.text === "string" && delta.text) {
          content += delta.text;
          yield { type: "text", delta: delta.text };
        } else if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
          const block = blocks.get(Number(data.index));
          if (block) block.json += delta.partial_json;
        }
        break;
      }
      case "content_block_stop": {
        const block = blocks.get(Number(data.index));
        if (block?.kind === "tool" && block.name) {
          const call = { id: block.id, name: block.name, arguments: parseToolArguments(block.json || "{}") };
          toolCalls.push(call);
          yield { type: "tool_call", call };
        }
        break;
      }
      case "error": {
        const error = data.error as { message?: unknown } | undefined;
        throw new Error(typeof error?.message === "string" ? error.message.slice(0, 200) : "El proveedor cortó la respuesta.");
      }
      case "message_stop":
        yield { type: "done", result: { content: content.trim(), toolCalls, model } };
        return;
      default:
        break;
    }
  }
  yield { type: "done", result: { content: content.trim(), toolCalls, model } };
}
