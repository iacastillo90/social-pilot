/**
 * Tipos del cliente LLM. El historial se guarda en un formato neutro y cada
 * protocolo (OpenAI o Anthropic) lo traduce al suyo al enviar.
 */

export type ToolCall = {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
};

/** Foto que acompaña un mensaje. `data` va en base64, sin el prefijo `data:`. */
export type ChatImage = { mime: "image/jpeg"; data: string };

export type ChatMessage =
  | { role: "system"; content: string }
  /**
   * `photo` queda guardado: dice que el mensaje traía una foto. `images` solo existe
   * en el pedido al modelo, nunca en el historial (ver `Conversation.context`).
   */
  | { role: "user"; content: string; photo?: true; images?: readonly ChatImage[] }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; content: string; toolCallId: string; toolName: string };

export type ToolDefinition = {
  name: string;
  description: string;
  /** JSON Schema de los argumentos. */
  parameters: Record<string, unknown>;
};

export type ChatRequest = {
  messages: readonly ChatMessage[];
  tools?: readonly ToolDefinition[];
  maxTokens?: number;
  temperature?: number;
  /** Cancela la llamada (barge-in, desconexión o el usuario que corta). */
  signal?: AbortSignal | undefined;
};

export type ChatResult = {
  content: string;
  toolCalls: ToolCall[];
  model: string;
};

/** Eventos de una respuesta en streaming. `done` siempre es el último. */
export type ChatStreamEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; call: ToolCall }
  | { type: "done"; result: ChatResult };

/** Pedido de una sola vuelta (sistema + texto), usado por el perfil y los borradores. */
export type LlmRequest = {
  system: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal | undefined;
};

export type LlmResponse = { text: string; model: string };

export interface LlmClient {
  /** Una vuelta sin herramientas: sistema + prompt → texto. */
  complete(request: LlmRequest): Promise<LlmResponse>;
  /** Historial y herramientas → respuesta completa. */
  chat(request: ChatRequest): Promise<ChatResult>;
  /** Igual que `chat`, pero emite el texto a medida que llega. */
  stream(request: ChatRequest): AsyncIterable<ChatStreamEvent>;
}

export class LlmError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "LlmError";
  }
}
