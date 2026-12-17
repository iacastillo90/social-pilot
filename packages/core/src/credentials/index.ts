import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { loadConfig } from "../config/index.js";
import { ValidationError } from "../errors.js";
import { readJsonFile, withFileLock, writeJsonFile } from "../storage/index.js";
import { LLM_FIELDS, NETWORKS, networkDefinition, type CredentialField, type NetworkId } from "./providers.js";

export * from "./providers.js";
export * from "./expiry.js";

export type CredentialValues = Record<string, string>;

export type CredentialsData = {
  llm: CredentialValues;
  networks: Partial<Record<NetworkId, CredentialValues>>;
  /** Token Bearer de cada conector MCP, por id del conector. */
  connectors?: Record<string, string>;
  updatedAt?: string;
};

/** Valor tal como lo ve la API: los secretos nunca salen completos. */
export type MaskedField = { set: boolean; value?: string; masked?: string };

export type MaskedCredentials = {
  llm: Record<string, MaskedField>;
  networks: Record<string, Record<string, MaskedField>>;
  updatedAt?: string;
};

/** Cambios a guardar: string = nuevo valor, null = borrar, ausente = dejar como está. */
export type CredentialPatch = Record<string, string | null | undefined>;

export interface CredentialsStore {
  read(): Promise<CredentialsData>;
  readMasked(): Promise<MaskedCredentials>;
  updateLlm(patch: CredentialPatch): Promise<MaskedCredentials>;
  updateNetwork(network: NetworkId, patch: CredentialPatch): Promise<MaskedCredentials>;
  /** Token del conector, o undefined si no tiene. */
  connectorToken(id: string): Promise<string | undefined>;
  /** Guarda (string) o borra (null) el token de un conector. */
  setConnectorToken(id: string, token: string | null): Promise<void>;
  /** Qué conectores tienen token, enmascarado. */
  maskedConnectorTokens(): Promise<Record<string, MaskedField>>;
}

type EncryptedFile = { version: 1; iv: string; tag: string; data: string };

const KEY_FILE = "secret.key";
const DATA_FILE = "credentials.enc.json";

export function maskSecret(value: string): string {
  if (value.length <= 8) return "••••";
  return `••••${value.slice(-4)}`;
}

/**
 * Clave de cifrado: SOCIAL_PILOT_SECRET_KEY si está definida (cualquier texto,
 * derivado con scrypt), si no una clave aleatoria guardada en secret.key con
 * permisos 600 dentro del almacenamiento. Con la variable definida, robar el
 * volumen no basta para leer las credenciales.
 */
async function loadKey(storageDir: string, envKey: string | undefined): Promise<Buffer> {
  if (envKey && envKey.trim() !== "") {
    return crypto.scryptSync(envKey, "social-pilot-credentials", 32);
  }
  const keyPath = path.join(storageDir, KEY_FILE);
  try {
    const raw = await fs.readFile(keyPath, "utf-8");
    const key = Buffer.from(raw.trim(), "base64");
    if (key.length !== 32) throw new Error(`${KEY_FILE} is corrupt`);
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await fs.mkdir(storageDir, { recursive: true });
  const key = crypto.randomBytes(32);
  try {
    await fs.writeFile(keyPath, key.toString("base64"), { encoding: "utf-8", mode: 0o600, flag: "wx" });
    return key;
  } catch (error) {
    // Otro proceso la creó al mismo tiempo: usar la suya.
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return loadKey(storageDir, undefined);
    throw error;
  }
}

function encrypt(key: Buffer, value: CredentialsData): EncryptedFile {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf-8"), cipher.final()]);
  return { version: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}

function decrypt(key: Buffer, file: EncryptedFile): CredentialsData {
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(file.iv, "base64"));
  decipher.setAuthTag(Buffer.from(file.tag, "base64"));
  try {
    const plain = Buffer.concat([decipher.update(Buffer.from(file.data, "base64")), decipher.final()]);
    return JSON.parse(plain.toString("utf-8")) as CredentialsData;
  } catch {
    throw new Error(
      "Cannot decrypt stored credentials: the encryption key changed (SOCIAL_PILOT_SECRET_KEY or secret.key).",
    );
  }
}

function maskGroup(fields: CredentialField[], values: CredentialValues | undefined): Record<string, MaskedField> {
  const out: Record<string, MaskedField> = {};
  for (const field of fields) {
    const value = values?.[field.key];
    if (value === undefined || value === "") {
      out[field.key] = { set: false };
    } else if (field.secret) {
      out[field.key] = { set: true, masked: maskSecret(value) };
    } else {
      out[field.key] = { set: true, value };
    }
  }
  return out;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/;

/** Fecha de un campo `date`: AAAA-MM-DD o ISO 8601 completo, y que exista en el calendario. */
export function isValidCredentialDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return false;
  return value.length !== 10 || new Date(time).toISOString().slice(0, 10) === value;
}

function applyPatch(fields: CredentialField[], current: CredentialValues | undefined, patch: CredentialPatch): CredentialValues {
  const allowed = new Set(fields.map((f) => f.key));
  const dates = new Map(fields.filter((f) => f.type === "date").map((f) => [f.key, f.label]));
  const next: CredentialValues = { ...(current ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (!allowed.has(key)) {
      throw new Error(`Unknown credential field: ${key}`);
    }
    if (value === undefined) continue;
    if (value === null || value.trim() === "") {
      delete next[key];
    } else {
      if (dates.has(key) && !isValidCredentialDate(value.trim())) {
        throw new ValidationError(`La fecha de "${dates.get(key) ?? key}" no es válida: usa AAAA-MM-DD.`);
      }
      next[key] = value.trim();
    }
  }
  return next;
}

class FileCredentialsStore implements CredentialsStore {
  private readonly filePath: string;

  constructor(
    private readonly storageDir: string,
    private readonly envKey: string | undefined,
  ) {
    this.filePath = path.join(storageDir, DATA_FILE);
  }

  async read(): Promise<CredentialsData> {
    const file = await readJsonFile<EncryptedFile | null>(this.filePath, null);
    if (!file) return { llm: {}, networks: {} };
    return decrypt(await loadKey(this.storageDir, this.envKey), file);
  }

  async readMasked(): Promise<MaskedCredentials> {
    const data = await this.read();
    const networks: MaskedCredentials["networks"] = {};
    for (const network of NETWORKS) {
      networks[network.id] = maskGroup(network.fields, data.networks[network.id]);
    }
    return {
      llm: maskGroup(LLM_FIELDS, data.llm),
      networks,
      ...(data.updatedAt ? { updatedAt: data.updatedAt } : {}),
    };
  }

  private async update(fn: (data: CredentialsData) => CredentialsData): Promise<MaskedCredentials> {
    await withFileLock(this.filePath, async () => {
      const key = await loadKey(this.storageDir, this.envKey);
      const file = await readJsonFile<EncryptedFile | null>(this.filePath, null);
      const current = file ? decrypt(key, file) : { llm: {}, networks: {} };
      const next = { ...fn(current), updatedAt: new Date().toISOString() };
      await writeJsonFile(this.filePath, encrypt(key, next));
      await fs.chmod(this.filePath, 0o600).catch(() => undefined);
    });
    return this.readMasked();
  }

  async updateLlm(patch: CredentialPatch): Promise<MaskedCredentials> {
    return this.update((data) => ({ ...data, llm: applyPatch(LLM_FIELDS, data.llm, patch) }));
  }

  async connectorToken(id: string): Promise<string | undefined> {
    return (await this.read()).connectors?.[id] || undefined;
  }

  async setConnectorToken(id: string, token: string | null): Promise<void> {
    const value = token?.trim();
    if (value && (value.length > 4096 || /\s/.test(value))) throw new ValidationError("El token del conector no puede tener espacios ni pasar de 4096 caracteres.");
    await this.update((data) => {
      const connectors = { ...(data.connectors ?? {}) };
      if (value) connectors[id] = value;
      else delete connectors[id];
      return { ...data, connectors };
    });
  }

  async maskedConnectorTokens(): Promise<Record<string, MaskedField>> {
    const out: Record<string, MaskedField> = {};
    for (const [id, token] of Object.entries((await this.read()).connectors ?? {})) {
      if (token) out[id] = { set: true, masked: maskSecret(token) };
    }
    return out;
  }

  async updateNetwork(network: NetworkId, patch: CredentialPatch): Promise<MaskedCredentials> {
    const definition = networkDefinition(network);
    if (!definition) throw new Error(`Unknown network: ${network}`);
    return this.update((data) => ({
      ...data,
      networks: { ...data.networks, [network]: applyPatch(definition.fields, data.networks[network], patch) },
    }));
  }
}

/** Largo mínimo recomendado para SOCIAL_PILOT_SECRET_KEY (p. ej. `openssl rand -base64 32` da 44). */
export const MIN_SECRET_KEY_LENGTH = 32;

/**
 * Revisa la clave del entorno. En producción una clave corta se adivina por
 * fuerza bruta (la sal de scrypt es fija), así que se rechaza al arrancar.
 * Fuera de producción solo devuelve un aviso. Sin clave se usa secret.key.
 */
export function checkSecretKey(envKey: string | undefined, nodeEnv: string | undefined = process.env.NODE_ENV): string | undefined {
  if (envKey === undefined || envKey.trim() === "") return undefined;
  if (envKey.trim().length >= MIN_SECRET_KEY_LENGTH) return undefined;
  const message =
    `SOCIAL_PILOT_SECRET_KEY must be at least ${MIN_SECRET_KEY_LENGTH} characters ` +
    "(generate one with: openssl rand -base64 32).";
  if (nodeEnv === "production") throw new Error(message);
  return message;
}

export function createCredentialsStore(storageDir?: string, envKey: string | undefined = process.env.SOCIAL_PILOT_SECRET_KEY): CredentialsStore {
  return new FileCredentialsStore(storageDir ?? loadConfig().storageDir, envKey);
}
