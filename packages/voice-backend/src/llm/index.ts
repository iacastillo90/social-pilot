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

  async chat(message: string): Promise<LLMResponse> {
    this.conversationHistory.push({ role: 'user', content: message });
    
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
          throw new Error(`Proveedor LLM no soportado: ${this.options.config.provider}`);
      }
      
      // Add assistant response to history
      if (response.content) {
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
        messages: this.conversationHistory,
        stream: false,
        options: { temperature },
      }),
    });
    
    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Ollama error: ${response.status} ${error}`);
    }
    
    const data = await response.json() as { message: { content: string; tool_calls?: ToolCall[] } };
    
    const result: LLMResponse = { content: data.message.content ?? '' };
    if (data.message.tool_calls) result.toolCalls = data.message.tool_calls;
    return result;
  }

  private async callOpenAI(): Promise<LLMResponse> {
    const { apiKey, model = 'gpt-4o', temperature = 0.7, baseUrl = 'https://api.openai.com/v1', keyRequired = false } = this.options.config;

    if (keyRequired && !apiKey) throw new Error('API key required for this provider');

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: this.conversationHistory,
        temperature,
        tools: this.options.tools?.map(t => ({
          type: 'function',
          function: {
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          },
        })),
        tool_choice: 'auto',
      }),
    });
    
    if (!response.ok) {
      const error = await response.text();
      throw new Error(`OpenAI error: ${response.status} ${error}`);
    }
    
    const data = await response.json() as { choices: Array<{ message: { content: string; tool_calls?: ToolCall[] } }> };
    const message = data.choices[0]?.message;
    
    const result: LLMResponse = { content: message?.content ?? '' };
    if (message?.tool_calls) result.toolCalls = message.tool_calls;
    return result;
  }

  private async callAnthropic(): Promise<LLMResponse> {
    const { apiKey, model = 'claude-3-5-sonnet-20241022', temperature = 0.7, baseUrl = 'https://api.anthropic.com/v1', keyRequired = true } = this.options.config;

    if (keyRequired && !apiKey) throw new Error('API key required for this provider');

    // Separate system prompt from messages
    const systemMessage = this.conversationHistory.find(m => m.role === 'system');
    const messages = this.conversationHistory.filter(m => m.role !== 'system');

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
        system: systemMessage?.content ?? '',
        messages: messages.map(m => ({ role: m.role, content: m.content })),
        temperature,
        max_tokens: 4096,
        tools: this.options.tools?.map(t => ({
          name: t.name,
          description: t.description,
          input_schema: t.parameters,
        })),
      }),
    });
    
    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Anthropic error: ${response.status} ${error}`);
    }
    
    const data = await response.json() as { content: Array<{ type: string; text?: string; name?: string; input?: Record<string, unknown> }> };
    
    let content = '';
    const toolCalls: ToolCall[] = [];
    
    for (const block of data.content) {
      if (block.type === 'text' && block.text) {
        content += block.text;
      } else if (block.type === 'tool_use' && block.name && block.input) {
        toolCalls.push({
          id: `call_${Date.now()}_${Math.random().toString(36).slice(2)}`,
          name: block.name,
          arguments: block.input,
        });
      }
    }
    
    const result: LLMResponse = { content };
    if (toolCalls.length > 0) result.toolCalls = toolCalls;
    return result;
  }

  private async callGemini(): Promise<LLMResponse> {
    const { apiKey, model = 'gemini-1.5-pro', temperature = 0.7, baseUrl = 'https://generativelanguage.googleapis.com/v1beta', keyRequired = true } = this.options.config;

    if (keyRequired && !apiKey) throw new Error('API key required for this provider');

    const response = await fetch(`${baseUrl}/models/${model}:generateContent?key=${apiKey ?? ''}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: this.conversationHistory.map(m => ({
          role: m.role === 'assistant' ? 'model' : m.role,
          parts: [{ text: m.content }],
        })),
        generationConfig: { temperature },
        tools: this.options.tools?.map(t => ({
          functionDeclarations: [{
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          }],
        })),
      }),
    });
    
    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Gemini error: ${response.status} ${error}`);
    }
    
    const data = await response.json() as { candidates: Array<{ content: { parts: Array<{ text?: string; functionCall?: { name: string; args: Record<string, unknown> } }> } }> };
    const parts = data.candidates[0]?.content?.parts ?? [];
    
    let content = '';
    const toolCalls: ToolCall[] = [];
    
    for (const part of parts) {
      if (part.text) {
        content += part.text;
      } else if (part.functionCall) {
        toolCalls.push({
          id: `call_${Date.now()}_${Math.random().toString(36).slice(2)}`,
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
    this.conversationHistory.push({
      role: 'tool',
      content: result,
      toolCallId,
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