import type { LLMMessage, LLMResponse, ToolCall } from './types.js';

export type ConversationLimits = {
  /** Mensajes que se conservan además del prompt de sistema (default 40). */
  maxMessages: number;
};

export const DEFAULT_CONVERSATION_LIMITS: ConversationLimits = { maxMessages: 40 };

/**
 * Historial de una conversación con el LLM. Guarda el prompt de sistema aparte
 * y recorta los mensajes más viejos por turnos completos: nunca deja un
 * resultado de herramienta sin la llamada que lo pidió.
 */
export class Conversation {
  private readonly system: LLMMessage;
  private history: LLMMessage[] = [];
  private readonly limits: ConversationLimits;

  constructor(systemPrompt: string, limits: Partial<ConversationLimits> = {}) {
    this.system = { role: 'system', content: systemPrompt };
    this.limits = { ...DEFAULT_CONVERSATION_LIMITS, ...limits };
    if (!Number.isInteger(this.limits.maxMessages) || this.limits.maxMessages < 2) {
      throw new Error('maxMessages debe ser un entero mayor o igual a 2.');
    }
  }

  addUser(content: string): void {
    this.history.push({ role: 'user', content });
    this.trim();
  }

  /** Una respuesta del modelo es un solo mensaje, con su texto y sus llamadas a herramientas. */
  addAssistant(response: LLMResponse): void {
    const toolCalls = response.toolCalls ?? [];
    this.history.push({
      role: 'assistant',
      content: response.content,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    });
    this.trim();
  }

  addToolResult(call: ToolCall, result: string): void {
    this.history.push({ role: 'tool', content: result, toolCallId: call.id, toolName: call.name });
    this.trim();
  }

  /** Estado actual, para deshacer un turno que falló o se canceló. */
  snapshot(): readonly LLMMessage[] {
    return [...this.history];
  }

  restore(snapshot: readonly LLMMessage[]): void {
    this.history = [...snapshot];
  }

  messages(): readonly LLMMessage[] {
    return [this.system, ...this.history];
  }

  size(): number {
    return this.history.length;
  }

  /**
   * Recorta desde el principio hasta un mensaje de usuario. Si el único turno
   * que queda es más largo que el límite (muchas herramientas encadenadas), se
   * conserva entero: el bucle ya limita las rondas.
   */
  private trim(): void {
    while (this.history.length > this.limits.maxMessages) {
      const nextUser = this.history.findIndex((message, index) => index > 0 && message.role === 'user');
      if (nextUser === -1) return;
      this.history = this.history.slice(nextUser);
    }
  }
}

export type ConversationStoreOptions = {
  systemPrompt: () => string;
  limits?: Partial<ConversationLimits>;
  /** Conversaciones abiertas a la vez; la menos usada se descarta (default 100). */
  maxConversations?: number;
};

/** Conversaciones por id (una por conexión de voz), con descarte de la menos usada. */
export class ConversationStore {
  private readonly conversations = new Map<string, Conversation>();
  private readonly options: ConversationStoreOptions;

  constructor(options: ConversationStoreOptions) {
    this.options = options;
  }

  get(id: string): Conversation {
    const existing = this.conversations.get(id);
    if (existing) {
      // Reinsertar la deja al final: el Map queda ordenado del menos al más usado.
      this.conversations.delete(id);
      this.conversations.set(id, existing);
      return existing;
    }
    const created = new Conversation(this.options.systemPrompt(), this.options.limits);
    this.conversations.set(id, created);
    this.evict();
    return created;
  }

  end(id: string): boolean {
    return this.conversations.delete(id);
  }

  has(id: string): boolean {
    return this.conversations.has(id);
  }

  size(): number {
    return this.conversations.size;
  }

  private evict(): void {
    const max = this.options.maxConversations ?? 100;
    while (this.conversations.size > max) {
      const oldest = this.conversations.keys().next().value;
      if (oldest === undefined) return;
      this.conversations.delete(oldest);
    }
  }
}
