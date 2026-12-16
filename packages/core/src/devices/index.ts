import crypto from "node:crypto";

import { z } from "zod";

import { loadConfig } from "../config/index.js";
import { JsonCollection } from "../planner/collection.js";

/**
 * Registro de dispositivos de voz (ESP32-S3). Cada equipo tiene su propio
 * token: se muestra una sola vez al crearlo y solo se guarda su SHA-256, así
 * que perder un equipo se resuelve revocando ese token sin tocar los demás.
 */

const iso = z.string().datetime({ offset: true });

export const deviceSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(80),
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** Últimos 4 caracteres del token, para reconocerlo sin mostrarlo. */
  tokenHint: z.string().max(8),
  createdAt: iso,
  lastSeenAt: iso.optional(),
  firmware: z.string().max(40).optional(),
});
export type DeviceRecord = z.infer<typeof deviceSchema>;
/** Lo que se muestra: nunca el hash. */
export type DeviceInfo = Omit<DeviceRecord, "tokenHash">;

export class DeviceInputError extends Error {}

export const DEVICE_TOKEN_PREFIX = "spd_";
export const MAX_DEVICES = 50;

const hashToken = (token: string): string => crypto.createHash("sha256").update(token, "utf8").digest("hex");

function present(record: DeviceRecord): DeviceInfo {
  const { tokenHash: _hash, ...info } = record;
  return info;
}

function cleanName(name: string): string {
  const value = name.replace(/\s+/g, " ").trim();
  if (!value) throw new DeviceInputError("El nombre del dispositivo no puede estar vacío.");
  if (value.length > 80) throw new DeviceInputError("El nombre del dispositivo supera 80 caracteres.");
  return value;
}

export class DeviceRegistry {
  private readonly items: JsonCollection<DeviceRecord>;
  private readonly now: () => Date;

  constructor(options: { storageDir?: string | undefined; now?: (() => Date) | undefined } = {}) {
    this.items = new JsonCollection(options.storageDir ?? loadConfig().storageDir, "devices.json", deviceSchema, "dispositivo", MAX_DEVICES);
    this.now = options.now ?? (() => new Date());
  }

  async list(): Promise<DeviceInfo[]> {
    return (await this.items.list()).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(present);
  }

  /** Crea un dispositivo y devuelve su token, que no se puede volver a leer. */
  async create(name: string): Promise<{ device: DeviceInfo; token: string }> {
    const token = `${DEVICE_TOKEN_PREFIX}${crypto.randomBytes(32).toString("base64url")}`;
    const record: DeviceRecord = {
      id: JsonCollection.newId("dev"),
      name: cleanName(name),
      tokenHash: hashToken(token),
      tokenHint: token.slice(-4),
      createdAt: this.now().toISOString(),
    };
    // No se borra un equipo viejo para hacer lugar: eso lo desconectaría sin aviso.
    if ((await this.items.list()).length >= MAX_DEVICES) {
      throw new DeviceInputError(`Ya hay ${MAX_DEVICES} dispositivos; borrá alguno antes de agregar otro.`);
    }
    await this.items.insert(record);
    return { device: present(record), token };
  }

  async rename(id: string, name: string): Promise<DeviceInfo> {
    const clean = cleanName(name);
    return present(await this.items.update(id, (d) => ({ ...d, name: clean })));
  }

  /** Revoca: el equipo deja de poder conectarse y hay que darle un token nuevo. */
  async remove(id: string): Promise<DeviceInfo> {
    return present(await this.items.remove(id));
  }

  /** Busca el dispositivo dueño del token (comparación en tiempo constante sobre los hashes). */
  async verify(token: unknown): Promise<DeviceInfo | undefined> {
    if (typeof token !== "string" || !token.startsWith(DEVICE_TOKEN_PREFIX) || token.length > 200) return undefined;
    const given = Buffer.from(hashToken(token), "hex");
    let found: DeviceRecord | undefined;
    for (const device of await this.items.list()) {
      if (crypto.timingSafeEqual(given, Buffer.from(device.tokenHash, "hex"))) found = device;
    }
    return found ? present(found) : undefined;
  }

  /** Anota la última conexión y la versión del firmware. */
  async touch(id: string, firmware?: string): Promise<void> {
    const at = this.now().toISOString();
    const version = firmware?.replace(/[^\w.+-]/g, "").slice(0, 40);
    await this.items.update(id, (d) => ({ ...d, lastSeenAt: at, ...(version ? { firmware: version } : {}) }));
  }
}

export function createDeviceRegistry(options: { storageDir?: string | undefined; now?: (() => Date) | undefined } = {}): DeviceRegistry {
  return new DeviceRegistry(options);
}
