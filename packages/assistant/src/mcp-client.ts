import { spawn, type ChildProcess } from 'node:child_process';

import type { ToolCallOptions, ToolInfo, ToolProvider } from './tools.js';

export type MCPClientConfig = {
  /** 'http' (Streamable HTTP, el de Docker) o 'stdio' (proceso local). */
  transport: 'stdio' | 'http';
  /** Para HTTP: URL del endpoint MCP. */
  httpUrl?: string;
  /** Para HTTP: token Bearer del servidor MCP. */
  authToken?: string;
  /** Para stdio: comando que inicia el servidor MCP (default `social-pilot-mcp`). */
  stdioCommand?: string;
  stdioArgs?: string[];
  /** Nombre con el que el cliente se presenta al servidor. */
  clientName?: string;
};

export type MCPTool = ToolInfo;

export interface MCPClientOptions {
  config: MCPClientConfig;
  onError: (error: Error) => void;
  onToolList?: (tools: MCPTool[]) => void;
}

/**
 * Cliente MCP mínimo (JSON-RPC por stdio o Streamable HTTP). Es la fuente de
 * herramientas del asistente, para la voz y para el chat.
 */
export class MCPClient implements ToolProvider {
  private options: MCPClientOptions;
  private transport: 'stdio' | 'http';
  private process: ChildProcess | null = null;
  private httpUrl: string | null = null;
  private pendingRequests = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private requestId = 0;
  private buffer = '';
  private initialized = false;
  private tools: MCPTool[] = [];

  constructor(options: MCPClientOptions) {
    this.options = options;
    this.transport = options.config.transport;
    this.httpUrl = options.config.httpUrl ?? null;
  }

  async connect(): Promise<void> {
    if (this.transport === 'stdio') {
      await this.connectStdio();
    } else {
      await this.connectHttp();
    }
  }

  private async connectStdio(): Promise<void> {
    const { stdioCommand = 'social-pilot-mcp', stdioArgs = [] } = this.options.config;
    
    this.process = spawn(stdioCommand, stdioArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, NODE_ENV: 'production' },
    });
    
    this.process.stdout?.on('data', (data) => {
      this.handleData(data.toString());
    });
    
    this.process.stderr?.on('data', (data) => {
      console.error(`[MCP stderr] ${data.toString()}`);
    });
    
    this.process.on('error', (err) => {
      this.options.onError(err);
    });
    
    this.process.on('exit', (code) => {
      console.log(`[MCP] Process exited with code ${code}`);
      this.initialized = false;
    });
    
    // Initialize MCP connection
    await this.sendRequest('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: this.options.config.clientName ?? 'social-pilot-assistant', version: '1.0.0' },
    });
    
    await this.sendNotification('notifications/initialized', {});
    
    // List tools
    const toolsResult = await this.sendRequest('tools/list', {});
    this.tools = (toolsResult as { tools: MCPTool[] }).tools ?? [];
    this.options.onToolList?.(this.tools);
    
    this.initialized = true;
  }

  private async connectHttp(): Promise<void> {
    if (!this.httpUrl) {
      throw new Error('HTTP URL required for HTTP transport');
    }

    await this.httpRpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: this.options.config.clientName ?? 'social-pilot-assistant', version: '1.0.0' },
    });

    await this.httpNotify('notifications/initialized', {});

    const toolsResult = await this.httpRpc('tools/list', {});
    this.tools = (toolsResult as { tools: MCPTool[] }).tools ?? [];
    this.options.onToolList?.(this.tools);

    this.initialized = true;
  }

  /** Cabeceras de cada request HTTP; el token del MCP va como Bearer. */
  private httpHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      // El transporte Streamable HTTP puede responder JSON o SSE; aceptamos ambos.
      Accept: 'application/json, text/event-stream',
    };
    const token = this.options.config.authToken;
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  private async httpRpc(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const id = ++this.requestId;
    const response = await fetch(this.requireHttpUrl(), {
      method: 'POST',
      headers: this.httpHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal: signal ?? null,
    });

    if (!response.ok) {
      throw new Error(`MCP HTTP error: ${response.status}`);
    }

    const messages = parseHttpMessages(response.headers.get('content-type'), await response.text());
    const reply = messages.find((message) => {
      const candidate = message as { id?: unknown };
      return candidate.id === id;
    }) as { result?: unknown; error?: { message: string } } | undefined;

    if (!reply) {
      throw new Error(`MCP HTTP response missing id ${id} for ${method}`);
    }
    if (reply.error) {
      throw new Error(reply.error.message);
    }
    return reply.result;
  }

  private async httpNotify(method: string, params: Record<string, unknown>): Promise<void> {
    const response = await fetch(this.requireHttpUrl(), {
      method: 'POST',
      headers: this.httpHeaders(),
      body: JSON.stringify({ jsonrpc: '2.0', method, params }),
    });

    if (!response.ok) {
      throw new Error(`MCP HTTP error: ${response.status}`);
    }
  }

  private requireHttpUrl(): string {
    if (!this.httpUrl) throw new Error('HTTP URL not set');
    return this.httpUrl;
  }

  private handleData(data: string): void {
    this.buffer += data;
    
    let newlineIndex;
    while ((newlineIndex = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      
      if (!line) continue;
      
      try {
        const message = JSON.parse(line);
        this.handleMessage(message);
      } catch (err) {
        console.error('[MCP] Failed to parse message:', line, err);
      }
    }
  }

  private handleMessage(message: unknown): void {
    const msg = message as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: unknown };
    
    // Response to our request
    if (msg.id !== undefined && this.pendingRequests.has(String(msg.id))) {
      const { resolve, reject } = this.pendingRequests.get(String(msg.id))!;
      this.pendingRequests.delete(String(msg.id));
      
      if (msg.error) {
        reject(new Error(msg.error.message));
      } else {
        resolve(msg.result);
      }
      return;
    }
    
    // Notification from server
    if (msg.method) {
      console.log(`[MCP] Notification: ${msg.method}`);
    }
  }

  async sendRequest(
    method: string,
    params: Record<string, unknown>,
    options: { signal?: AbortSignal | undefined } = {},
  ): Promise<unknown> {
    options.signal?.throwIfAborted();
    // Se usa también durante `initialize`, antes de marcar `initialized`.
    if (this.transport === 'http') {
      return this.httpRpc(method, params, options.signal);
    }

    if (!this.process?.stdin) {
      throw new Error('MCP stdio process is not running');
    }

    const id = ++this.requestId;
    const request = { jsonrpc: '2.0', id, method, params };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingRequests.has(String(id))) {
          this.pendingRequests.delete(String(id));
          reject(new Error(`MCP request timeout: ${method}`));
        }
      }, 30000);

      const settle = (fn: () => void) => {
        clearTimeout(timer);
        fn();
      };
      this.pendingRequests.set(String(id), {
        resolve: (value) => settle(() => resolve(value)),
        reject: (error) => settle(() => reject(error)),
      });

      this.process?.stdin?.write(JSON.stringify(request) + '\n', (err) => {
        if (err) {
          this.pendingRequests.delete(String(id));
          settle(() => reject(err));
        }
      });
    });
  }

  async sendNotification(method: string, params: Record<string, unknown>): Promise<void> {
    if (this.transport === 'http') {
      await this.httpNotify(method, params);
      return;
    }
    this.process?.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  getTools(): MCPTool[] {
    return this.tools;
  }

  /** Herramientas del servidor; vuelve a pedirlas para ver las que se agregaron. */
  async listTools(options: ToolCallOptions = {}): Promise<ToolInfo[]> {
    const result = (await this.sendRequest('tools/list', {}, options)) as { tools?: MCPTool[] };
    this.tools = result.tools ?? this.tools;
    return this.tools;
  }

  /**
   * Ejecuta una herramienta. Por HTTP, `signal` aborta la request; por stdio solo
   * se comprueba antes de enviar. Las herramientas con efecto no ejecutan nada:
   * crean una acción pendiente que un humano aprueba.
   */
  async callTool(
    name: string,
    args: Record<string, unknown>,
    options: { signal?: AbortSignal | undefined } = {},
  ): Promise<string> {
    const result = await this.sendRequest('tools/call', { name, arguments: args }, options);

    const toolResult = result as { content?: Array<{ type: string; text?: string }>; isError?: boolean };
    const text = (toolResult.content ?? [])
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('\n');
    // Un error de la herramienta (validación, cupo agotado) no es un resultado: se informa como error.
    if (toolResult.isError) throw new Error(text || `La herramienta ${name} falló.`);
    return text;
  }

  isConnected(): boolean {
    return this.initialized;
  }

  async disconnect(): Promise<void> {
    if (this.process) {
      this.process.kill('SIGTERM');
      this.process = null;
    }
    this.initialized = false;
  }
}

/**
 * Parsea la respuesta de un POST MCP Streamable HTTP: puede ser JSON plano
 * (`application/json`) o eventos SSE (`text/event-stream`). Los keep-alives y
 * mensajes sin `data:` se ignoran.
 */
export function parseHttpMessages(contentType: string | null, body: string): unknown[] {
  const type = contentType?.toLowerCase() ?? '';
  if (type.includes('text/event-stream')) {
    return parseSseMessages(body);
  }

  const trimmed = body.trim();
  if (!trimmed) return [];

  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    // Algunos servidores devuelven SSE con content-type incorrecto.
    return parseSseMessages(body);
  }
}

export function parseSseMessages(body: string): unknown[] {
  const messages: unknown[] = [];

  for (const block of body.split(/\r?\n\r?\n/)) {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart());
    if (dataLines.length === 0) continue;

    const data = dataLines.join('\n').trim();
    if (!data || data === '[DONE]') continue;

    try {
      messages.push(JSON.parse(data));
    } catch {
      // Fragmento incompleto o keep-alive: se descarta.
    }
  }

  return messages;
}

export function createMCPClient(options: MCPClientOptions): MCPClient {
  return new MCPClient(options);
}