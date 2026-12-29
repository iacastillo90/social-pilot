import type { Conversation } from "./conversation.js";
import type { ChatImage, ChatRequest, ChatResult, LlmClient, ToolCall, ToolDefinition } from "./llm/types.js";
import { readConfirmation, type ToolDecision } from "./policy.js";
import type { ToolCallOptions } from "./tools.js";
import { wrapUntrusted } from "./untrusted.js";

export const DEFAULT_MAX_TOOL_ROUNDS = 5;
/** Una confirmación vieja no se puede aprobar con un "sí" suelto horas después. */
export const CONFIRMATION_TTL_MS = 5 * 60_000;

export type TurnEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; id: string; tool: string; args: Record<string, unknown> }
  | { type: "tool_result"; id: string; tool: string; result: string }
  | { type: "tool_error"; id: string; tool: string; message: string }
  | {
      type: "confirmation_required";
      id: string;
      tool: string;
      args: Record<string, unknown>;
      /** `external_content`: la política la dejaba pasar, pero el modelo leyó contenido externo. */
      reason?: "policy" | "external_content";
    }
  | { type: "confirmation_resolved"; tool: string; decision: "approve" | "reject" };

export type ToolTrust = { untrustedOutput: boolean; readOnly: boolean };

export type TurnInput = {
  conversation: Conversation;
  systemPrompt: string;
  userText: string;
  /** Fotos de este turno. Viven en memoria hasta que termina y nunca se guardan. */
  images?: readonly ChatImage[] | undefined;
  llm: Pick<LlmClient, "chat" | "stream">;
  tools: readonly ToolDefinition[];
  decide: (toolName: string) => ToolDecision;
  /**
   * Qué se sabe de cada herramienta: si su resultado viene de afuera (se envuelve
   * como no confiable) y si solo lee. Sin esto, ningún resultado se envuelve y
   * no hay escalada.
   */
  trust?: ((toolName: string) => ToolTrust | undefined) | undefined;
  callTool: (name: string, args: Record<string, unknown>, options: ToolCallOptions) => Promise<string>;
  /** Decisión explícita sobre la confirmación pendiente (botón del chat). Si falta, se lee del texto. */
  confirmation?: "approve" | "reject" | undefined;
  /**
   * Sin la persona delante (rutinas, tareas en segundo plano): lo que pediría un
   * "sí" no se ejecuta ni queda esperando; el modelo recibe un error y sigue.
   */
  unattended?: boolean | undefined;
  /** Cancela el turno entre pasos y en cada llamada al LLM o a una herramienta. */
  signal?: AbortSignal | undefined;
  /** Emite el texto a medida que llega (voz y chat). */
  stream?: boolean;
  maxToolRounds?: number;
  now?: () => Date;
  onEvent?: (event: TurnEvent) => void;
};

/**
 * Un turno del asistente: el LLM responde y, mientras pida herramientas, se
 * ejecutan según la política y se le devuelven los resultados. Un error de
 * herramienta no corta el turno: se le informa al modelo.
 *
 * Si el turno falla o se cancela, la conversación vuelve a como estaba: nunca
 * queda una llamada sin su resultado, que el proveedor rechazaría después.
 */
export async function runTurn(input: TurnInput): Promise<string> {
  const { conversation, signal } = input;
  const maxRounds = input.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
  const now = input.now ?? (() => new Date());
  const emit = (event: TurnEvent): void => input.onEvent?.(event);

  signal?.throwIfAborted();
  const before = conversation.snapshot();
  try {
    conversation.addUser(input.userText, { photo: Boolean(input.images?.length) });
    await resolvePendingConfirmation(input, now, emit);

    for (let round = 0; round <= maxRounds; round += 1) {
      const response = await askModel(input, emit);
      signal?.throwIfAborted();

      if (response.toolCalls.length === 0) {
        conversation.addAssistant(response);
        return response.content;
      }
      if (round === maxRounds) break;
      conversation.addAssistant(response);

      for (const call of response.toolCalls) {
        const result = await handleToolCall(input, call, now, emit);
        signal?.throwIfAborted();
        conversation.addToolResult(call, result);
      }
    }
    throw new Error("El asistente encadenó demasiadas llamadas a herramientas.");
  } catch (error) {
    conversation.restore(before);
    throw error;
  }
}

async function askModel(input: TurnInput, emit: (event: TurnEvent) => void): Promise<ChatResult> {
  const request: ChatRequest = {
    messages: input.conversation.context(input.systemPrompt, input.images),
    tools: input.tools,
    signal: input.signal,
  };
  if (!input.stream) return input.llm.chat(request);

  for await (const event of input.llm.stream(request)) {
    if (event.type === "text") emit({ type: "text", delta: event.delta });
    else if (event.type === "done") return event.result;
  }
  throw new Error("El asistente cortó la respuesta antes de terminar.");
}

async function handleToolCall(
  input: TurnInput,
  call: ToolCall,
  now: () => Date,
  emit: (event: TurnEvent) => void,
): Promise<string> {
  let decision = input.tools.some((tool) => tool.name === call.name) ? input.decide(call.name) : "deny";
  let reason: "policy" | "external_content" = "policy";

  // Defensa contra instrucciones escondidas: si el modelo tiene contenido externo
  // a la vista, nada que escriba sale sin un "sí" de la persona. Lo decide el
  // código, no el modelo, y una herramienta sin datos de confianza cuenta como escritura.
  if (decision === "allow" && input.trust && input.trust(call.name)?.readOnly !== true && input.conversation.hasUntrustedContext()) {
    decision = "confirm";
    reason = "external_content";
  }

  if (decision === "deny") {
    emit({ type: "tool_error", id: call.id, tool: call.name, message: "Herramienta no disponible." });
    return JSON.stringify({ error: `La herramienta ${call.name} no está disponible para el asistente.` });
  }

  if (decision === "confirm" && input.unattended) {
    emit({ type: "tool_error", id: call.id, tool: call.name, message: "Necesita confirmación y no hay nadie para darla." });
    return JSON.stringify({
      error:
        reason === "external_content"
          ? "No se ejecutó: leíste contenido externo y sin la persona nadie puede confirmar un cambio. Dejalo anotado como sugerencia en tu resultado."
          : "No se ejecutó: esta acción pide un sí de la persona y ahora no está. Dejala anotada como sugerencia en tu resultado.",
    });
  }

  if (decision === "confirm") {
    if (input.conversation.pendingConfirmation) {
      return JSON.stringify({ error: "Ya hay una acción esperando confirmación. Resolvé esa primero." });
    }
    input.conversation.setPendingConfirmation({ call, requestedAt: now().toISOString() });
    emit({ type: "confirmation_required", id: call.id, tool: call.name, args: call.arguments, reason });
    return JSON.stringify({
      status: "confirmation_required",
      message:
        reason === "external_content"
          ? "No se ejecutó: en esta conversación hay contenido externo y por eso cualquier cambio necesita confirmación. Contale al usuario en una frase qué vas a hacer y por qué, y pedile un sí o un no."
          : "No se ejecutó. Contale al usuario en una frase qué vas a hacer y pedile que confirme con un sí o que lo cancele con un no.",
    });
  }

  return execute(input, call, emit);
}

async function execute(input: TurnInput, call: ToolCall, emit: (event: TurnEvent) => void): Promise<string> {
  emit({ type: "tool_call", id: call.id, tool: call.name, args: call.arguments });
  try {
    const result = await input.callTool(call.name, call.arguments, { signal: input.signal });
    emit({ type: "tool_result", id: call.id, tool: call.name, result });
    return input.trust?.(call.name)?.untrustedOutput ? wrapUntrusted(call.name, result) : result;
  } catch (error) {
    input.signal?.throwIfAborted();
    const message = error instanceof Error ? error.message : String(error);
    emit({ type: "tool_error", id: call.id, tool: call.name, message });
    // El texto de un error también lo escribe quien está del otro lado (una página,
    // un servidor MCP ajeno): vuelve envuelto igual que un resultado.
    const body = JSON.stringify({ error: message });
    return input.trust?.(call.name)?.untrustedOutput ? wrapUntrusted(call.name, body) : body;
  }
}

/**
 * Si había una acción esperando un "sí", este mensaje la resuelve. Aprobada,
 * se ejecuta y su resultado entra al historial como una llamada nueva, así el
 * modelo responde con el resultado real. Cualquier otro mensaje la descarta.
 */
async function resolvePendingConfirmation(input: TurnInput, now: () => Date, emit: (event: TurnEvent) => void): Promise<void> {
  const pending = input.conversation.pendingConfirmation;
  if (!pending) return;
  input.conversation.setPendingConfirmation(undefined);

  const expired = now().getTime() - Date.parse(pending.requestedAt) > CONFIRMATION_TTL_MS;
  const decision = input.confirmation ?? readConfirmation(input.userText);
  if (expired || decision === null) return;

  emit({ type: "confirmation_resolved", tool: pending.call.name, decision });
  if (decision === "reject") return;

  const call: ToolCall = { ...pending.call, id: `confirmed_${pending.call.id}` };
  input.conversation.addAssistant({ content: "", toolCalls: [call] });
  const result = await execute(input, call, emit);
  input.signal?.throwIfAborted();
  input.conversation.addToolResult(call, result);
}
