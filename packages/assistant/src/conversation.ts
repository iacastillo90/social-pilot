import type { ChatMessage, ChatResult, ToolCall } from "./llm/types.js";
import { isUntrustedResult } from "./untrusted.js";

/** `routine`: una rutina o una tarea en segundo plano, sin la persona delante. */
export type ConversationChannel = "chat" | "voice" | "telegram" | "routine";

/** Acción que el modelo pidió y que espera un "sí" explícito del usuario. */
export type PendingConfirmation = {
  call: ToolCall;
  requestedAt: string;
};

export type ConversationRecord = {
  id: string;
  channel: ConversationChannel;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** Historial sin el prompt de sistema, que se arma en cada turno. */
  messages: ChatMessage[];
  pendingConfirmation?: PendingConfirmation;
};

export type ConversationSummary = Omit<ConversationRecord, "messages" | "pendingConfirmation"> & {
  messageCount: number;
  hasPendingConfirmation: boolean;
};

export type ConversationLimits = {
  /** Mensajes que ve el modelo en cada turno, además del sistema (default 40). */
  contextMessages: number;
  /** Mensajes que se guardan por conversación (default 400). */
  storedMessages: number;
};

export const DEFAULT_CONVERSATION_LIMITS: ConversationLimits = { contextMessages: 40, storedMessages: 400 };

type Snapshot = { messages: ChatMessage[]; pendingConfirmation: PendingConfirmation | undefined; title: string };

const TITLE_LENGTH = 60;

/**
 * Historial de una conversación. Recorta siempre por turnos completos: nunca
 * deja un resultado de herramienta sin la llamada que lo pidió, que el
 * proveedor rechazaría.
 */
export class Conversation {
  private readonly record: ConversationRecord;
  private readonly limits: ConversationLimits;

  constructor(record: ConversationRecord, limits: Partial<ConversationLimits> = {}) {
    this.record = { ...record, messages: [...record.messages] };
    this.limits = { ...DEFAULT_CONVERSATION_LIMITS, ...limits };
    if (!Number.isInteger(this.limits.contextMessages) || this.limits.contextMessages < 2) {
      throw new Error("contextMessages debe ser un entero mayor o igual a 2.");
    }
    if (!Number.isInteger(this.limits.storedMessages) || this.limits.storedMessages < this.limits.contextMessages) {
      throw new Error("storedMessages debe ser un entero mayor o igual a contextMessages.");
    }
  }

  get id(): string {
    return this.record.id;
  }

  get pendingConfirmation(): PendingConfirmation | undefined {
    return this.record.pendingConfirmation;
  }

  setPendingConfirmation(pending: PendingConfirmation | undefined): void {
    if (pending) this.record.pendingConfirmation = pending;
    else delete this.record.pendingConfirmation;
  }

  addUser(content: string): void {
    this.record.messages.push({ role: "user", content });
    if (!this.record.title) this.record.title = titleFrom(content);
    this.trimStored();
  }

  /** Una respuesta del modelo es un solo mensaje, con su texto y sus llamadas a herramientas. */
  addAssistant(response: Pick<ChatResult, "content" | "toolCalls">): void {
    this.record.messages.push({
      role: "assistant",
      content: response.content,
      ...(response.toolCalls.length > 0 ? { toolCalls: response.toolCalls } : {}),
    });
  }

  addToolResult(call: ToolCall, result: string): void {
    this.record.messages.push({ role: "tool", content: result, toolCallId: call.id, toolName: call.name });
  }

  /**
   * Hay contenido externo en lo que el modelo ve: mientras siga en la ventana de
   * contexto, las escrituras piden un "sí" aunque la política las deje pasar.
   */
  hasUntrustedContext(): boolean {
    return cutAtTurn(this.record.messages, this.limits.contextMessages).some(
      (message) => message.role === "tool" && isUntrustedResult(message.content),
    );
  }

  snapshot(): Snapshot {
    return {
      messages: [...this.record.messages],
      pendingConfirmation: this.record.pendingConfirmation,
      title: this.record.title,
    };
  }

  restore(snapshot: Snapshot): void {
    this.record.messages = [...snapshot.messages];
    this.record.title = snapshot.title;
    this.setPendingConfirmation(snapshot.pendingConfirmation);
  }

  /** Lo que ve el modelo: el sistema y los últimos turnos completos. */
  context(systemPrompt: string): ChatMessage[] {
    return [{ role: "system", content: systemPrompt }, ...cutAtTurn(this.record.messages, this.limits.contextMessages)];
  }

  messages(): readonly ChatMessage[] {
    return this.record.messages;
  }

  toRecord(now: Date = new Date()): ConversationRecord {
    return { ...this.record, messages: [...this.record.messages], updatedAt: now.toISOString() };
  }

  private trimStored(): void {
    this.record.messages = cutAtTurn(this.record.messages, this.limits.storedMessages);
  }
}

/**
 * Los últimos `max` mensajes, empezando en un mensaje del usuario. Si el turno
 * en curso solo ya supera el límite (muchas herramientas), se conserva entero:
 * el bucle limita las rondas.
 */
function cutAtTurn(messages: ChatMessage[], max: number): ChatMessage[] {
  if (messages.length <= max) return messages;
  let start = messages.length - max;
  while (start < messages.length && messages[start]!.role !== "user") start += 1;
  if (start >= messages.length) {
    for (start = messages.length - 1; start > 0 && messages[start]!.role !== "user"; start -= 1);
  }
  return messages.slice(start);
}

export function titleFrom(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= TITLE_LENGTH ? clean : `${clean.slice(0, TITLE_LENGTH - 1).trimEnd()}…`;
}

export function summarize(record: ConversationRecord): ConversationSummary {
  return {
    id: record.id,
    channel: record.channel,
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    messageCount: record.messages.length,
    hasPendingConfirmation: Boolean(record.pendingConfirmation),
  };
}
