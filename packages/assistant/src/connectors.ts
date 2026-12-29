import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import {
  assertConnectorAddress,
  connectorToolName,
  defaultConnectorDecision,
  splitConnectorToolName,
  summarizeConnectorCall,
  type Connector,
  type ConnectorCallPayload,
  type ConnectorDecision,
  type ConnectorLookup,
  type ConnectorStore,
  type CredentialsStore,
  type PendingAction,
  UNCERTAIN_META,
  UncertainResultError,
  WHATSAPP_WEB_SEND_TOOL,
} from "@social-pilot/core";

import type { ToolAnnotations, ToolCallOptions, ToolInfo, ToolProvider } from "./tools.js";

/** Herramienta tal como la anuncia el servidor remoto. */
export type RemoteTool = {
  name: string;
  description?: string | undefined;
  inputSchema: Record<string, unknown>;
  annotations?: ToolAnnotations | undefined;
};

/** `uncertain`: la herramienta avisa que falló sin saber si tuvo efecto. */
export type RemoteResult = { text: string; isError: boolean; uncertain?: boolean | undefined };

/** Lo mínimo que el hub necesita de una sesión con un servidor MCP. */
export interface RemoteSession {
  listTools(options: { signal?: AbortSignal | undefined; timeoutMs: number }): Promise<RemoteTool[]>;
  callTool(name: string, args: Record<string, unknown>, options: { signal?: AbortSignal | undefined; timeoutMs: number }): Promise<RemoteResult>;
  close(): Promise<void>;
}

export type ConnectRemote = (url: string, token: string | undefined) => Promise<RemoteSession>;

/** Estado de un conector para Ajustes. */
export type ConnectorStatus = {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  readOnly: boolean;
  state: "ok" | "error" | "off";
  error?: string;
  tools: { name: string; description: string; decision: ConnectorDecision; defaultDecision: ConnectorDecision; readOnly: boolean }[];
};

export type ConnectorHubOptions = {
  store: ConnectorStore;
  credentials: Pick<CredentialsStore, "connectorToken">;
  /** Deja una llamada que escribe en la cola de aprobación (ActionService.queueConnectorCall). */
  queue: (input: Omit<ConnectorCallPayload, "summary">) => Promise<PendingAction>;
  connect?: ConnectRemote | undefined;
  timeoutMs?: number | undefined;
  /** Cuánto se reutiliza la lista de herramientas de un servidor. */
  listTtlMs?: number | undefined;
  now?: () => number;
};

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const DESCRIPTION_MAX = 1024;
const RESULT_MAX = 20_000;

/** `calls`: escrituras en curso. Una sesión retirada con llamadas se cierra al terminar la última. */
type Entry = { calls?: number; retired?: boolean; key: string; session?: Promise<RemoteSession>; tools?: RemoteTool[]; listedAt?: number; error?: string };

/** Texto legible de un resultado MCP: el texto tal cual, el resto descrito. */
export function connectorResultText(result: { content?: unknown; structuredContent?: unknown }): string {
  const parts: string[] = [];
  for (const item of Array.isArray(result.content) ? result.content : []) {
    const block = item as { type?: unknown; text?: unknown; resource?: { uri?: unknown; text?: unknown } };
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "resource" && typeof block.resource?.text === "string") parts.push(block.resource.text);
    else if (block.type === "resource_link" || block.type === "resource") parts.push(`[recurso ${String((block as { uri?: unknown }).uri ?? block.resource?.uri ?? "")}]`);
    else if (typeof block.type === "string") parts.push(`[${block.type}]`);
  }
  if (!parts.length && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent));
  const text = parts.join("\n").trim() || "(sin contenido)";
  return text.length > RESULT_MAX ? `${text.slice(0, RESULT_MAX)}…` : text;
}

/**
 * Sesión real con el SDK oficial por Streamable HTTP, con el token como Bearer.
 * Antes de conectar revisa a qué IP apunta el nombre (`assertConnectorAddress`);
 * `lookup` se inyecta en las pruebas para no tocar el DNS real.
 */
export function createStreamableHttpConnect(options: { lookup?: ConnectorLookup | undefined } = {}): ConnectRemote {
  return async (url, token) => {
    await assertConnectorAddress(url, options.lookup);
    return openStreamableHttp(url, token);
  };
}

export const connectStreamableHttp: ConnectRemote = createStreamableHttpConnect();

async function openStreamableHttp(url: string, token: string | undefined): Promise<RemoteSession> {
  const client = new Client({ name: "social-pilot", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: token ? { Authorization: `Bearer ${token}` } : {}, redirect: "error" },
  });
  await client.connect(transport, { timeout: 15_000 });
  return {
    async listTools({ signal, timeoutMs }) {
      const tools: RemoteTool[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const res = await client.listTools(cursor ? { cursor } : {}, { timeout: timeoutMs, ...(signal ? { signal } : {}) });
        for (const tool of res.tools) {
          tools.push({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema as Record<string, unknown>,
            annotations: tool.annotations as ToolAnnotations | undefined,
          });
        }
        cursor = res.nextCursor;
        if (!cursor) break;
      }
      return tools;
    },
    async callTool(name, args, { signal, timeoutMs }) {
      const res = await client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs, ...(signal ? { signal } : {}) });
      return { text: connectorResultText(res as { content?: unknown; structuredContent?: unknown }), isError: res.isError === true, uncertain: res._meta?.[UNCERTAIN_META] === true };
    },
    async close() {
      await client.close();
    },
  };
}

/** Errores del protocolo que no dicen si la herramienta alcanzó a hacer algo. */
const IN_DOUBT = new Set<number>([ErrorCode.RequestTimeout, ErrorCode.ConnectionClosed, ErrorCode.InternalError]);

/** El servidor contestó que no: la llamada no quedó en el aire. */
function isRemoteRejection(error: unknown): boolean {
  return error instanceof McpError && !IN_DOUBT.has(error.code);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Herramientas de los servidores MCP externos que el usuario conectó en Ajustes.
 * Cada herramienta se publica como `<conector>__<herramienta>` con su permiso:
 * `allow` llama al servidor, `approve` deja la llamada en la cola para que un
 * humano la apruebe y `deny` la oculta. Todo resultado remoto es no confiable.
 */
export class ConnectorHub implements ToolProvider {
  private readonly entries = new Map<string, Entry>();
  private readonly connect: ConnectRemote;
  private readonly timeoutMs: number;
  private readonly listTtlMs: number;
  private readonly now: () => number;

  constructor(private readonly options: ConnectorHubOptions) {
    this.connect = options.connect ?? connectStreamableHttp;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.listTtlMs = options.listTtlMs ?? 60_000;
    this.now = options.now ?? Date.now;
  }

  private async session(connector: Connector): Promise<{ entry: Entry; session: RemoteSession }> {
    const token = await this.options.credentials.connectorToken(connector.id);
    const key = `${connector.url}\n${token ?? ""}`;
    let entry = this.entries.get(connector.id);
    if (entry && entry.key !== key) {
      await this.drop(connector.id);
      entry = undefined;
    }
    if (!entry) {
      entry = { key };
      this.entries.set(connector.id, entry);
    }
    // Una sola conexión por conector aunque lleguen dos pedidos a la vez.
    entry.session ??= this.connect(connector.url, token);
    return { entry, session: await entry.session };
  }

  private async drop(id: string): Promise<void> {
    const entry = this.entries.get(id);
    this.entries.delete(id);
    if (entry?.calls) {
      entry.retired = true;
      return;
    }
    await entry?.session?.then((s) => s.close()).catch(() => undefined);
  }

  /** Corre `fn` con la sesión; si falla la sesión (se cayó o venció), reconecta una vez. */
  private async withSession<T>(connector: Connector, fn: (session: RemoteSession, entry: Entry) => Promise<T>): Promise<T> {
    try {
      const { entry, session } = await this.session(connector);
      return await fn(session, entry);
    } catch (first) {
      await this.drop(connector.id);
      try {
        const { entry, session } = await this.session(connector);
        return await fn(session, entry);
      } catch {
        throw first;
      }
    }
  }

  /**
   * Llama una sola vez a una herramienta que puede escribir. Antes pide la lista,
   * que se puede repetir sin efecto y renueva una sesión vencida; la llamada no se
   * repite nunca. Si se corta o no contesta, el resultado es incierto.
   */
  private async callOnce(connector: Connector, tool: string, args: Record<string, unknown>, options: { signal?: AbortSignal | undefined } = {}): Promise<RemoteResult> {
    await this.remoteTools(connector, { signal: options.signal, fresh: true });
    const { entry, session } = await this.session(connector);
    entry.calls = (entry.calls ?? 0) + 1;
    let result: RemoteResult;
    try {
      result = await session.callTool(tool, args, { signal: options.signal, timeoutMs: this.timeoutMs });
    } catch (error) {
      if (isRemoteRejection(error)) throw error;
      // Otra llamada pudo haber abierto ya una sesión nueva: esa no se toca.
      if (this.entries.get(connector.id) === entry) await this.drop(connector.id);
      throw new UncertainResultError(`Resultado incierto: ${connector.name} no respondió (${errorText(error)})`, { cause: error });
    } finally {
      entry.calls -= 1;
      if (entry.retired && entry.calls === 0) await session.close().catch(() => undefined);
    }
    if (result.isError && result.uncertain) throw new UncertainResultError(result.text);
    return result;
  }

  private async remoteTools(connector: Connector, options: { signal?: AbortSignal | undefined; fresh?: boolean } = {}): Promise<RemoteTool[]> {
    const cached = this.entries.get(connector.id);
    if (!options.fresh && cached?.tools && cached.listedAt !== undefined && this.now() - cached.listedAt < this.listTtlMs) return cached.tools;
    return this.withSession(connector, async (session, entry) => {
      const tools = (await session.listTools({ signal: options.signal, timeoutMs: this.timeoutMs })).filter(
        (t) => TOOL_NAME.test(connectorToolName(connector.id, t.name)),
      );
      entry.tools = tools;
      entry.listedAt = this.now();
      delete entry.error;
      return tools;
    });
  }

  private decisionFor(connector: Connector, tool: RemoteTool | undefined, name: string): ConnectorDecision {
    // En solo lectura, lo que el servidor no marca como lectura no existe para el modelo.
    if (connector.readOnly && tool?.annotations?.readOnlyHint !== true) return "deny";
    return connector.tools[name] ?? defaultConnectorDecision(tool?.annotations);
  }

  private toToolInfo(connector: Connector, tool: RemoteTool, decision: ConnectorDecision): ToolInfo {
    const base = `[${connector.name}] ${tool.description?.trim() || tool.name}`;
    const note = decision === "approve" ? " Esta herramienta no se ejecuta en el momento: deja la llamada en la cola hasta que el usuario la apruebe." : "";
    const description = `${base.slice(0, DESCRIPTION_MAX - note.length)}${note}`;
    const annotations: ToolAnnotations =
      decision === "approve"
        ? { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
        : { ...(tool.annotations ?? {}), openWorldHint: true };
    return { name: connectorToolName(connector.id, tool.name), description, inputSchema: tool.inputSchema, annotations };
  }

  async listTools(options: ToolCallOptions = {}): Promise<ToolInfo[]> {
    const connectors = (await this.options.store.list()).filter((c) => c.enabled);
    const lists = await Promise.all(
      connectors.map(async (connector) => {
        try {
          const tools = await this.remoteTools(connector, { signal: options.signal });
          return tools.flatMap((tool) => {
            const decision = this.decisionFor(connector, tool, tool.name);
            return decision === "deny" ? [] : [this.toToolInfo(connector, tool, decision)];
          });
        } catch (error) {
          // Un servidor caído no deja al asistente sin sus herramientas propias.
          const entry = this.entries.get(connector.id) ?? { key: "" };
          entry.error = errorText(error);
          this.entries.set(connector.id, entry);
          return [];
        }
      }),
    );
    return lists.flat();
  }

  /** True si el nombre es de un conector guardado (aunque esté apagado). */
  async owns(name: string): Promise<boolean> {
    const split = splitConnectorToolName(name);
    return Boolean(split && (await this.options.store.get(split.connector)));
  }

  private async resolve(name: string): Promise<{ connector: Connector; tool: string; remote: RemoteTool | undefined; decision: ConnectorDecision }> {
    const split = splitConnectorToolName(name);
    const connector = split ? await this.options.store.get(split.connector) : undefined;
    if (!split || !connector) throw new Error(`No existe la herramienta ${name}.`);
    if (!connector.enabled) throw new Error(`El conector ${connector.name} está apagado.`);
    const remote = (await this.remoteTools(connector)).find((t) => t.name === split.tool);
    const decision = this.decisionFor(connector, remote, split.tool);
    if (decision === "deny") throw new Error(`La herramienta ${split.tool} de ${connector.name} no está permitida.`);
    return { connector, tool: split.tool, remote, decision };
  }

  async callTool(name: string, args: Record<string, unknown>, options: ToolCallOptions = {}): Promise<string> {
    const resolved = await this.resolve(name);
    const { connector, tool, remote } = resolved;
    // Cerraduras, alarmas, portones y WhatsApp Web: siempre a la cola, aunque la herramienta esté permitida.
    const decision =
      resolved.decision === "allow" && (tool === WHATSAPP_WEB_SEND_TOOL || (remote?.annotations?.readOnlyHint !== true && sensitiveHomeTarget(args)))
        ? "approve"
        : resolved.decision;
    if (decision === "approve") {
      const action = await this.options.queue({ connector: connector.id, connectorName: connector.name, tool, args });
      return [
        `Quedó en la cola de aprobación (acción ${action.id}). No se ejecutó todavía: se ejecuta cuando el usuario la apruebe.`,
        summarizeConnectorCall(connector.name, tool, args),
      ].join("\n");
    }
    // Solo una lectura se puede repetir si se cae la sesión.
    const result =
      remote?.annotations?.readOnlyHint === true
        ? await this.withSession(connector, (session) => session.callTool(tool, args, { signal: options.signal, timeoutMs: this.timeoutMs }))
        : await this.callOnce(connector, tool, args, { signal: options.signal });
    if (result.isError) throw new Error(result.text);
    return result.text;
  }

  /**
   * Ejecuta una llamada que un humano ya aprobó. Revisa de nuevo que el conector
   * siga prendido y la herramienta no se haya prohibido desde que se encoló. La
   * llamada sale una sola vez, aunque falle.
   */
  async execute(payload: ConnectorCallPayload): Promise<{ text: string }> {
    const connector = await this.options.store.get(payload.connector);
    if (!connector) throw new Error(`El conector ${payload.connectorName} ya no existe.`);
    if (!connector.enabled) throw new Error(`El conector ${connector.name} está apagado.`);
    if (connector.tools[payload.tool] === "deny") throw new Error(`La herramienta ${payload.tool} de ${connector.name} ya no está permitida.`);
    if (connector.readOnly) throw new Error(`${connector.name} está en solo lectura: no ejecuto cambios.`);
    const result = await this.callOnce(connector, payload.tool, payload.args);
    if (result.isError) throw new Error(result.text);
    return { text: result.text };
  }

  /** Estado de cada conector para Ajustes. `fresh` vuelve a pedir la lista. */
  async status(options: { fresh?: boolean; only?: string } = {}): Promise<ConnectorStatus[]> {
    const connectors = (await this.options.store.list()).filter((c) => !options.only || c.id === options.only);
    return Promise.all(
      connectors.map(async (connector): Promise<ConnectorStatus> => {
        const base = { id: connector.id, name: connector.name, url: connector.url, enabled: connector.enabled, readOnly: connector.readOnly === true };
        if (!connector.enabled && !options.fresh) return { ...base, state: "off", tools: [] };
        try {
          const tools = await this.remoteTools(connector, { fresh: options.fresh ?? false });
          return {
            ...base,
            state: connector.enabled ? "ok" : "off",
            tools: tools.map((tool) => ({
              name: tool.name,
              description: tool.description ?? "",
              decision: this.decisionFor(connector, tool, tool.name),
              defaultDecision: defaultConnectorDecision(tool.annotations),
              readOnly: tool.annotations?.readOnlyHint === true,
            })),
          };
        } catch (error) {
          return { ...base, state: "error", error: errorText(error), tools: [] };
        }
      }),
    );
  }

  /** Olvida la sesión y la lista de un conector (al cambiar su URL, token o borrarlo). */
  forget(id: string): Promise<void> {
    return this.drop(id);
  }

  async close(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.drop(id)));
  }
}

/** Suma las herramientas de los conectores a las propias. Las propias tienen prioridad. */
export function withConnectors(base: ToolProvider, hub: ConnectorHub): ToolProvider {
  return {
    async listTools(options) {
      const [own, remote] = await Promise.all([base.listTools(options), hub.listTools(options)]);
      const names = new Set(own.map((t) => t.name));
      return [...own, ...remote.filter((t) => !names.has(t.name))];
    },
    async callTool(name, args, options) {
      return (await hub.owns(name)) ? hub.callTool(name, args, options) : base.callTool(name, args, options);
    },
  };
}

/** Dominios de Home Assistant que nunca se tocan sin aprobación. */
export const SENSITIVE_HOME_DOMAINS = ["lock", "alarm_control_panel", "cover", "valve", "siren"] as const;
const SENSITIVE_WORDS = /\b(cerradura|cerrojo|puerta|port[oó]n|garaje|garage|alarma|lock|door|gate|alarm)s?\b/i;

/** Hasta dónde se busca dentro de los argumentos (`target`, `service_data`…). Más hondo cuenta como sensible. */
const HOME_ARGS_DEPTH = 6;

function isSensitiveDomain(value: string): boolean {
  return (SENSITIVE_HOME_DOMAINS as readonly string[]).includes(value.split(".")[0]?.trim().toLowerCase() ?? "");
}

/**
 * Si una llamada apunta a algo sensible de la casa: un dominio de la lista, una
 * entidad o un servicio de esos dominios (`lock.puerta`, `lock.unlock`) o un nombre
 * que suena a cerradura, puerta, portón o alarma. Busca también dentro de objetos
 * (`target: { entity_id }`) y en listas separadas por comas, que Home Assistant
 * acepta. Ante la duda, cuenta como sensible.
 */
export function sensitiveHomeTarget(args: Record<string, unknown>, depth = 0): string | undefined {
  for (const [key, value] of Object.entries(args)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item && typeof item === "object") {
        const found = depth >= HOME_ARGS_DEPTH ? key : sensitiveHomeTarget(item as Record<string, unknown>, depth + 1);
        if (found) return found;
      } else if (typeof item === "string") {
        if (["domain", "entity_id", "service", "action"].includes(key)) {
          const hit = item.split(",").find(isSensitiveDomain);
          if (hit) return hit.trim();
        }
        if (["name", "area", "device_class"].includes(key) && SENSITIVE_WORDS.test(item)) return item;
      }
    }
  }
  return undefined;
}
