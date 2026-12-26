import { isIP } from "node:net";

import { z } from "zod";

import { loadConfig } from "../config/index.js";
import { JsonCollection } from "../planner/collection.js";

/**
 * Conectores: servidores MCP de terceros (GitHub, Notion, un Gmail propio…) que
 * la persona suma desde Ajustes. Sus herramientas aparecen en el asistente con el
 * nombre `<conector>__<herramienta>`.
 *
 * Qué puede hacer cada herramienta lo decide la persona, no el servidor:
 * - `allow`: el asistente la usa directo.
 * - `approve`: llamarla no hace nada todavía; crea una acción en la cola y se
 *   ejecuta recién cuando un humano la aprueba.
 * - `deny`: el asistente ni la ve.
 * Lo que la persona no fijó toma el default: las de solo lectura, `allow`; el
 * resto, `approve`.
 *
 * El token del servidor no vive acá: va cifrado en el almacén de credenciales.
 */

export const CONNECTOR_DECISIONS = ["allow", "approve", "deny"] as const;
export type ConnectorDecision = (typeof CONNECTOR_DECISIONS)[number];

export const CONNECTOR_ID_PATTERN = /^[a-z][a-z0-9-]{1,23}$/;
export const MAX_CONNECTORS = 20;
/** Separador entre el conector y la herramienta en el nombre que ve el modelo. */
export const CONNECTOR_TOOL_SEPARATOR = "__";
/** Ids que usa el propio servidor (el correo, ver `queueEmailReply`). */
export const RESERVED_CONNECTOR_IDS: readonly string[] = ["email"];

const iso = z.string().datetime({ offset: true });

export const connectorSchema = z.object({
  id: z.string().regex(CONNECTOR_ID_PATTERN),
  name: z.string().min(1).max(60),
  url: z.string().url().max(500),
  enabled: z.boolean(),
  /**
   * Solo lectura: el modelo ve únicamente las herramientas que el servidor marca
   * de lectura (`readOnlyHint`); las demás quedan prohibidas aunque Ajustes diga otra cosa.
   */
  readOnly: z.boolean().default(false),
  /** Decisión por herramienta (nombre original del servidor). */
  tools: z.record(z.string().max(128), z.enum(CONNECTOR_DECISIONS)).default({}),
  createdAt: iso,
  updatedAt: iso,
});
export type Connector = z.infer<typeof connectorSchema>;

/** Llamada a una herramienta de un conector que espera aprobación en la cola. */
export type ConnectorCallPayload = {
  connector: string;
  connectorName: string;
  tool: string;
  args: Record<string, unknown>;
  /** Lo que ve quien aprueba: la herramienta y sus argumentos, armado por el código. */
  summary: string;
};

export class ConnectorInputError extends Error {
  override name = "ConnectorInputError";
}

/** Default de una herramienta sin decisión guardada. */
export function defaultConnectorDecision(annotations: { readOnlyHint?: boolean | undefined } | undefined): ConnectorDecision {
  return annotations?.readOnlyHint === true ? "allow" : "approve";
}

/** Nombre de la herramienta para el modelo: `github__create_issue`. */
export function connectorToolName(connectorId: string, tool: string): string {
  return `${connectorId}${CONNECTOR_TOOL_SEPARATOR}${tool}`;
}

/** Separa `github__create_issue` en conector y herramienta, si tiene la forma. */
export function splitConnectorToolName(name: string): { connector: string; tool: string } | undefined {
  const at = name.indexOf(CONNECTOR_TOOL_SEPARATOR);
  if (at <= 0) return undefined;
  const connector = name.slice(0, at);
  const tool = name.slice(at + CONNECTOR_TOOL_SEPARATOR.length);
  return CONNECTOR_ID_PATTERN.test(connector) && tool ? { connector, tool } : undefined;
}

/** Texto para la cola: "GitHub · create_issue" y los argumentos de a uno por línea. */
export function summarizeConnectorCall(connectorName: string, tool: string, args: Record<string, unknown>): string {
  const lines = Object.entries(args).map(([key, value]) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return `${key}: ${text.length > 300 ? `${text.slice(0, 300)}…` : text}`;
  });
  return [`${connectorName} · ${tool}`, ...lines].join("\n");
}

const PRIVATE_V4 = [/^10\./, /^127\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./];

/**
 * Dirección de un conector: https a cualquier host, o http solo dentro de la red
 * propia (localhost, IP privada, nombre de un contenedor o .local). Nunca con
 * usuario y clave en la URL ni a direcciones link-local (metadatos de la nube).
 */
export function validateConnectorUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ConnectorInputError("La dirección del conector no es una URL válida.");
  }
  if (url.username || url.password) throw new ConnectorInputError("No pongas usuario ni clave en la URL: usa el campo de token.");
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (/^169\.254\./.test(host) || /^fe80:/i.test(host) || host === "metadata.google.internal") {
    throw new ConnectorInputError("Esa dirección no se puede usar como conector.");
  }
  if (url.protocol === "https:") return url.toString();
  if (url.protocol !== "http:") throw new ConnectorInputError("El conector va por https (o http dentro de tu red).");
  const ipKind = isIP(host);
  const local =
    host === "localhost" ||
    (ipKind === 4 && PRIVATE_V4.some((re) => re.test(host))) ||
    (ipKind === 6 && (host === "::1" || /^f[cd]/i.test(host))) ||
    (ipKind === 0 && (!host.includes(".") || /\.(local|lan|internal|home\.arpa)$/.test(host)));
  if (!local) throw new ConnectorInputError("Por internet el conector va por https; http solo dentro de tu red.");
  return url.toString();
}

export type ConnectorStoreOptions = { storageDir?: string | undefined; now?: () => Date };

export class ConnectorStore {
  private readonly items: JsonCollection<Connector>;
  private readonly now: () => Date;

  constructor(options: ConnectorStoreOptions = {}) {
    const dir = options.storageDir ?? loadConfig().storageDir;
    this.items = new JsonCollection(dir, "connectors.json", connectorSchema, "conector", MAX_CONNECTORS);
    this.now = options.now ?? (() => new Date());
  }

  list(): Promise<Connector[]> {
    return this.items.list();
  }

  get(id: string): Promise<Connector | undefined> {
    return this.items.get(id);
  }

  require(id: string): Promise<Connector> {
    return this.items.require(id);
  }

  async create(input: { id: string; name: string; url: string; readOnly?: boolean | undefined }): Promise<Connector> {
    const id = input.id.trim().toLowerCase();
    if (!CONNECTOR_ID_PATTERN.test(id)) {
      throw new ConnectorInputError("El id va en minúsculas, números y guiones, de 2 a 24 caracteres, y empieza con una letra.");
    }
    // Reservado para el correo propio: un servidor MCP con ese id recibiría las respuestas de correo aprobadas.
    if (RESERVED_CONNECTOR_IDS.includes(id)) throw new ConnectorInputError(`El id "${id}" está reservado.`);
    const name = input.name.trim();
    if (!name || name.length > 60) throw new ConnectorInputError("El nombre tiene que tener entre 1 y 60 caracteres.");
    const url = validateConnectorUrl(input.url);
    const existing = await this.items.list();
    if (existing.some((c) => c.id === id)) throw new ConnectorInputError(`Ya hay un conector con el id ${id}.`);
    if (existing.length >= MAX_CONNECTORS) throw new ConnectorInputError(`Se pueden tener hasta ${MAX_CONNECTORS} conectores.`);
    const at = this.now().toISOString();
    return this.items.insert({ id, name, url, enabled: true, readOnly: input.readOnly === true, tools: {}, createdAt: at, updatedAt: at });
  }

  async update(
    id: string,
    patch: {
      name?: string | undefined;
      url?: string | undefined;
      enabled?: boolean | undefined;
      readOnly?: boolean | undefined;
      tools?: Record<string, ConnectorDecision> | undefined;
    },
  ): Promise<Connector> {
    const name = patch.name?.trim();
    if (patch.name !== undefined && (!name || name.length > 60)) throw new ConnectorInputError("El nombre tiene que tener entre 1 y 60 caracteres.");
    const url = patch.url !== undefined ? validateConnectorUrl(patch.url) : undefined;
    return this.items.update(id, (c) => ({
      ...c,
      ...(name ? { name } : {}),
      ...(url ? { url } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.readOnly !== undefined ? { readOnly: patch.readOnly } : {}),
      ...(patch.tools ? { tools: { ...c.tools, ...patch.tools } } : {}),
      updatedAt: this.now().toISOString(),
    }));
  }

  remove(id: string): Promise<Connector> {
    return this.items.remove(id);
  }
}

export function createConnectorStore(options: ConnectorStoreOptions = {}): ConnectorStore {
  return new ConnectorStore(options);
}
