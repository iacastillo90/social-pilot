import type { VoiceBackendConfig, LLMMessage, LLMResponse, ToolCall } from '../types.js';

export interface LLMServiceOptions {
  config: VoiceBackendConfig['llm'];
  onError: (error: Error) => void;
  tools?: Array<{
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  }>;
}

type OpenAIToolCall = {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: unknown };
};

type OllamaToolCall = {
  function?: { name?: string; arguments?: unknown };
};

function parseArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Argumentos inválidos: se usan vacíos para no romper la conversación.
    }
  }
  return {};
}

export function normalizeOpenAIToolCalls(raw: OpenAIToolCall[] | undefined): ToolCall[] {
  if (!raw || raw.length === 0) return [];

  return raw
    .map((call, index) => ({
      id: call.id ?? `call_${index}_${crypto.randomUUID()}`,
      name: call.function?.name ?? '',
      arguments: parseArguments(call.function?.arguments),
    }))
    .filter((call) => call.name !== '');
}

export function normalizeOllamaToolCalls(raw: OllamaToolCall[] | undefined): ToolCall[] {
  if (!raw || raw.length === 0) return [];

  return raw
    .map((call) => ({
      id: `call_${crypto.randomUUID()}`,
      name: call.function?.name ?? '',
      arguments: parseArguments(call.function?.arguments),
    }))
    .filter((call) => call.name !== '');
}

/** Historial en el formato de `/chat/completions` (OpenAI, FreeLLMAPI, OpenRouter). */
export function toOpenAIMessages(history: LLMMessage[]): unknown[] {
  return history.map((message) => {
    if (message.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: message.toolCallId ?? '',
        content: message.content,
      };
    }
    if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: message.content === '' ? null : message.content,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        })),
      };
    }
    return { role: message.role, content: message.content };
  });
}

/** Historial en el formato de `/api/chat` de Ollama. */
export function toOllamaMessages(history: LLMMessage[]): unknown[] {
  return history.map((message) => {
    if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: message.content,
        tool_calls: message.toolCalls.map((call) => ({
          function: { name: call.name, arguments: call.arguments },
        })),
      };
    }
    if (message.role === 'tool') {
      return { role: 'tool', content: message.content };
    }
    return { role: message.role, content: message.content };
  });
}

/** Historial en el formato de `/messages` de Anthropic. */
export function toAnthropicMessages(history: LLMMessage[]): unknown[] {
  const messages: unknown[] = [];

  for (let index = 0; index < history.length; index += 1) {
    const message = history[index]!;
    if (message.role === 'system') continue;

    if (message.role === 'tool') {
      const results: unknown[] = [];
      let cursor = index;
      while (cursor < history.length && history[cursor]!.role === 'tool') {
        const toolMessage = history[cursor]!;
        results.push({
          type: 'tool_result',
          tool_use_id: toolMessage.toolCallId ?? '',
          content: toolMessage.content,
        });
        cursor += 1;
      }
      messages.push({ role: 'user', content: results });
      index = cursor - 1;
      continue;
    }

    if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
      const blocks: unknown[] = [];
      if (message.content !== '') blocks.push({ type: 'text', text: message.content });
      for (const call of message.toolCalls) {
        blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.arguments });
      }
      messages.push({ role: 'assistant', content: blocks });
      continue;
    }

    messages.push({ role: message.role, content: message.content });
  }

  return messages;
}

/** Historial en el formato de `generateContent` de Gemini. */
export function toGeminiContents(history: LLMMessage[]): unknown[] {
  return history
    .filter((message) => message.role !== 'system')
    .map((message) => {
      if (message.role === 'tool') {
        return {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: message.toolName ?? '',
                response: { result: message.content },
              },
            },
          ],
        };
      }
      if (message.role === 'assistant') {
        const parts: unknown[] = [];
        if (message.content !== '') parts.push({ text: message.content });
        for (const call of message.toolCalls ?? []) {
          parts.push({ functionCall: { name: call.name, args: call.arguments } });
        }
        return { role: 'model', parts };
      }
      return { role: 'user', parts: [{ text: message.content }] };
    });
}

export function systemInstruction(history: LLMMessage[]): string {
  return history.find((message) => message.role === 'system')?.content ?? '';
}

export class LLMService {
  private options: LLMServiceOptions;
  private conversationHistory: LLMMessage[] = [];

  constructor(options: LLMServiceOptions) {
    this.options = options;
    this.initializeHistory();
  }

  private initializeHistory(): void {
    const systemPrompt = this.options.config.systemPrompt ??
      'Eres un asistente de voz para gestionar LinkedIn. Responde en español argentino.';

    this.conversationHistory = [
      { role: 'system', content: systemPrompt },
    ];
  }

  async chat(message?: string): Promise<LLMResponse> {
    if (message !== undefined && message.trim() !== '') {
      this.conversationHistory.push({ role: 'user', content: message });
    }

    try {
      let response: LLMResponse;

      switch (this.options.config.provider) {
        case 'ollama':
          response = await this.callOllama();
          break;
        case 'openai':
          response = await this.callOpenAI();
          break;
        case 'anthropic':
          response = await this.callAnthropic();
          break;
        case 'gemini':
          response = await this.callGemini();
          break;
        default:
          throw new Error(`Proveedor LLM no soportado: ${String(this.options.config.provider)}`);
      }

      if (response.content !== '') {
        this.conversationHistory.push({ role: 'assistant', content: response.content });
      }

      if (response.toolCalls && response.toolCalls.length > 0) {
        this.conversationHistory.push({
          role: 'assistant',
          content: '',
          toolCalls: response.toolCalls,
        });
      }

      return response;
    } catch (error) {
      this.options.onError(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  private async callOllama(): Promise<LLMResponse> {
    const { baseUrl = 'http://localhost:11434', model, temperature = 0.7 } = this.options.config;

    const response = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: toOllamaMessages(this.conversationHistory),
        stream: false,
        options: { temperature },
        tools: this.options.tools?.map((tool) => ({
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        })),
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Ollama error: ${response.status} ${error}`);
    }

    const data = await response.json() as {
      message: { content?: string; tool_calls?: OllamaToolCall[] };
    };

    const result: LLMResponse = { content: data.message.content ?? '' };
    const toolCalls = normalizeOllamaToolCalls(data.message.tool_calls);
    if (toolCalls.length > 0) result.toolCalls = toolCalls;
    return result;
  }

  private async callOpenAI(): Promise<LLMResponse> {
    const {
      apiKey,
      model = 'gpt-4o',
      temperature = 0.7,
      baseUrl = 'https://api.openai.com/v1',
      keyRequired = false,
    } = this.options.config;

    if (keyRequired && !apiKey) throw new Error('API key required for this provider');

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: toOpenAIMessages(this.conversationHistory),
        temperature,
        tools: this.options.tools?.map((tool) => ({
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        })),
        tool_choice: this.options.tools && this.options.tools.length > 0 ? 'auto' : undefined,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`OpenAI error: ${response.status} ${error}`);
    }

    const data = await response.json() as {
      choices: Array<{ message: { content?: string | null; tool_calls?: OpenAIToolCall[] } }>;
    };
    const message = data.choices[0]?.message;

    const result: LLMResponse = { content: message?.content ?? '' };
    const toolCalls = normalizeOpenAIToolCalls(message?.tool_calls);
    if (toolCalls.length > 0) result.toolCalls = toolCalls;
    return result;
  }

  private async callAnthropic(): Promise<LLMResponse> {
    const {
      apiKey,
      model = 'claude-3-5-sonnet-20241022',
      temperature = 0.7,
      baseUrl = 'https://api.anthropic.com/v1',
      keyRequired = true,
    } = this.options.config;

    if (keyRequired && !apiKey) throw new Error('API key required for this provider');

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    };
    if (apiKey) headers['x-api-key'] = apiKey;

    const response = await fetch(`${baseUrl}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        system: systemInstruction(this.conversationHistory),
        messages: toAnthropicMessages(this.conversationHistory),
        temperature,
        max_tokens: 4096,
        tools: this.options.tools?.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters,
        })),
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Anthropic error: ${response.status} ${error}`);
    }

    const data = await response.json() as {
      content: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
    };

    let content = '';
    const toolCalls: ToolCall[] = [];

    for (const block of data.content) {
      if (block.type === 'text' && block.text) {
        content += block.text;
      } else if (block.type === 'tool_use' && block.name) {
        toolCalls.push({
          id: block.id ?? `call_${crypto.randomUUID()}`,
          name: block.name,
          arguments: block.input ?? {},
        });
      }
    }

    const result: LLMResponse = { content };
    if (toolCalls.length > 0) result.toolCalls = toolCalls;
    return result;
  }

  private async callGemini(): Promise<LLMResponse> {
    const {
      apiKey,
      model = 'gemini-1.5-pro',
      temperature = 0.7,
      baseUrl = 'https://generativelanguage.googleapis.com/v1beta',
      keyRequired = true,
    } = this.options.config;

    if (keyRequired && !apiKey) throw new Error('API key required for this provider');

    const system = systemInstruction(this.conversationHistory);

    const response = await fetch(`${baseUrl}/models/${model}:generateContent?key=${apiKey ?? ''}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(system !== '' ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents: toGeminiContents(this.conversationHistory),
        generationConfig: { temperature },
        tools: this.options.tools?.map((tool) => ({
          functionDeclarations: [{
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          }],
        })),
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Gemini error: ${response.status} ${error}`);
    }

    const data = await response.json() as {
      candidates: Array<{
        content: { parts: Array<{ text?: string; functionCall?: { name: string; args: Record<string, unknown> } }> };
      }>;
    };
    const parts = data.candidates[0]?.content?.parts ?? [];

    let content = '';
    const toolCalls: ToolCall[] = [];

    for (const part of parts) {
      if (part.text) {
        content += part.text;
      } else if (part.functionCall) {
        toolCalls.push({
          id: `call_${crypto.randomUUID()}`,
          name: part.functionCall.name,
          arguments: part.functionCall.args,
        });
      }
    }

    const result: LLMResponse = { content };
    if (toolCalls.length > 0) result.toolCalls = toolCalls;
    return result;
  }

  addToolResult(toolCallId: string, result: string): void {
    const toolName = this.conversationHistory
      .flatMap((message) => message.toolCalls ?? [])
      .find((call) => call.id === toolCallId)?.name;

    this.conversationHistory.push({
      role: 'tool',
      content: result,
      toolCallId,
      ...(toolName ? { toolName } : {}),
    });
  }

  clearHistory(): void {
    this.initializeHistory();
  }

  getHistory(): LLMMessage[] {
    return [...this.conversationHistory];
  }
}

export function createLLMService(options: LLMServiceOptions): LLMService {
  return new LLMService(options);
}
