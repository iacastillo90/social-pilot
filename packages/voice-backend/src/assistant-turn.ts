import type { Conversation } from './conversation.js';
import type { LLMMessage, LLMResponse } from './types.js';

export const DEFAULT_MAX_TOOL_ROUNDS = 5;

export type CompleteFn = (
  messages: readonly LLMMessage[],
  options: { signal?: AbortSignal | undefined },
) => Promise<LLMResponse>;

export type CallToolFn = (
  name: string,
  args: Record<string, unknown>,
  options: { signal?: AbortSignal | undefined },
) => Promise<string>;

export type AssistantTurnEvent =
  | { type: 'tool_call'; tool: string; args: Record<string, unknown> }
  | { type: 'tool_result'; tool: string; result: string }
  | { type: 'tool_error'; tool: string; message: string };

export type AssistantTurnInput = {
  conversation: Conversation;
  userText: string;
  complete: CompleteFn;
  callTool: CallToolFn;
  /** Cancela el turno entre pasos y en cada llamada al LLM o a una herramienta. */
  signal?: AbortSignal | undefined;
  maxToolRounds?: number;
  onEvent?: (event: AssistantTurnEvent) => void;
};

/**
 * Un turno del asistente: el LLM responde y, mientras pida herramientas, se
 * ejecutan y se le devuelven los resultados. Un error de herramienta no corta
 * el turno: se le informa al modelo para que responda en consecuencia.
 *
 * Si el turno falla o se cancela, la conversación vuelve a como estaba: nunca
 * queda una llamada a herramienta sin su resultado, que el proveedor rechazaría
 * en el turno siguiente.
 */
export async function runAssistantTurn(input: AssistantTurnInput): Promise<string> {
  const { conversation, complete, callTool, signal } = input;
  const maxRounds = input.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
  const emit = (event: AssistantTurnEvent): void => input.onEvent?.(event);

  signal?.throwIfAborted();
  const before = conversation.snapshot();
  try {
    conversation.addUser(input.userText);
    for (let round = 0; round <= maxRounds; round += 1) {
      const response = await complete(conversation.messages(), { signal });
      signal?.throwIfAborted();

      const toolCalls = response.toolCalls ?? [];
      if (toolCalls.length === 0) {
        conversation.addAssistant(response);
        return response.content;
      }
      if (round === maxRounds) break;
      conversation.addAssistant(response);

      for (const call of toolCalls) {
        emit({ type: 'tool_call', tool: call.name, args: call.arguments });
        let result: string;
        try {
          result = await callTool(call.name, call.arguments, { signal });
          emit({ type: 'tool_result', tool: call.name, result });
        } catch (error) {
          signal?.throwIfAborted();
          const message = error instanceof Error ? error.message : String(error);
          emit({ type: 'tool_error', tool: call.name, message });
          result = JSON.stringify({ error: message });
        }
        signal?.throwIfAborted();
        conversation.addToolResult(call, result);
      }
    }
    throw new Error('El asistente encadenó demasiadas llamadas a herramientas.');
  } catch (error) {
    conversation.restore(before);
    throw error;
  }
}
