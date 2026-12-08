import type { VoiceBackendConfig, MCPTool } from '../types.js';
import { spawn, ChildProcess } from 'child_process';

export interface MCPClientOptions {
  config: VoiceBackendConfig['mcp'];
  onError: (error: Error) => void;
  onToolList?: (tools: MCPTool[]) => void;
}

export class MCPClient {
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
      clientInfo: { name: 'voice-backend', version: '1.0.0' },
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
    
    // Initialize via HTTP
    await this.httpRequest('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'voice-backend', version: '1.0.0' },
    });
    
    await this.httpRequest('notifications/initialized', {});
    
    const toolsResult = await this.httpRequest('tools/list', {});
    this.tools = (toolsResult as { tools: MCPTool[] }).tools ?? [];
    this.options.onToolList?.(this.tools);
    
    this.initialized = true;
  }

  private async httpRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!this.httpUrl) throw new Error('HTTP URL not set');
    
    const response = await fetch(this.httpUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: ++this.requestId,
        method,
        params,
      }),
    });
    
    if (!response.ok) {
      throw new Error(`MCP HTTP error: ${response.status}`);
    }
    
    const data = await response.json() as { result?: unknown; error?: { message: string } };
    
    if (data.error) {
      throw new Error(data.error.message);
    }
    
    return data.result;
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

  async sendRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!this.initialized) {
      throw new Error('MCP client not initialized');
    }
    
    const id = ++this.requestId;
    const request = { jsonrpc: '2.0', id, method, params };
    
    return new Promise((resolve, reject) => {
      this.pendingRequests.set(String(id), { resolve, reject });
      
      const payload = JSON.stringify(request) + '\n';
      
      if (this.transport === 'stdio') {
        this.process?.stdin?.write(payload, (err) => {
          if (err) {
            this.pendingRequests.delete(String(id));
            reject(err);
          }
        });
      } else {
        // HTTP transport uses httpRequest directly
        this.httpRequest(method, params).then(resolve).catch(reject);
      }
      
      // Timeout
      setTimeout(() => {
        if (this.pendingRequests.has(String(id))) {
          this.pendingRequests.delete(String(id));
          reject(new Error(`MCP request timeout: ${method}`));
        }
      }, 30000);
    });
  }

  async sendNotification(method: string, params: Record<string, unknown>): Promise<void> {
    const request = { jsonrpc: '2.0', method, params };
    const payload = JSON.stringify(request) + '\n';
    
    if (this.transport === 'stdio') {
      this.process?.stdin?.write(payload);
    }
  }

  getTools(): MCPTool[] {
    return this.tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await this.sendRequest('tools/call', {
      name,
      arguments: args,
    });
    
    const toolResult = result as { content: Array<{ type: string; text: string }> };
    return toolResult.content
      .filter((c) => c.type === 'text')
      .map((c) => c.text)
      .join('\n');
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

export function createMCPClient(options: MCPClientOptions): MCPClient {
  return new MCPClient(options);
}