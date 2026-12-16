import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import type { MediaAccess } from "@social-pilot/adapters";

import type { MediaStore } from "./media.js";

/**
 * Enlaces públicos y temporales a imágenes de publicaciones.
 *
 * Instagram no recibe bytes: descarga la imagen desde una URL pública. Para no
 * abrir el almacén de medios, la API firma un enlace de corta duración
 * (HMAC-SHA256 sobre id y vencimiento) que solo sirve para un `post_image`.
 */

/** Vigencia del enlace: Instagram descarga la imagen al crear el contenedor. */
export const PUBLIC_MEDIA_TTL_SECONDS = 60 * 60;

const SECRET_FILE = "public-media.key";

/** Lee o crea (una vez, con permisos 0600) la clave que firma los enlaces. */
export async function loadPublicMediaSecret(storageDir: string): Promise<Buffer> {
  const file = path.join(storageDir, SECRET_FILE);
  try {
    const existing = await fs.readFile(file);
    if (existing.length >= 32) return existing;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await fs.mkdir(storageDir, { recursive: true });
  const secret = crypto.randomBytes(32);
  try {
    await fs.writeFile(file, secret, { mode: 0o600, flag: "wx" });
    return secret;
  } catch (error) {
    // Otro proceso la creó primero: se usa la suya.
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return fs.readFile(file);
    throw error;
  }
}

function sign(secret: Buffer, id: string, exp: number): string {
  return crypto.createHmac("sha256", secret).update(`${id}.${exp}`).digest("base64url");
}

/** Firma un enlace para `id` que vence en `ttlSeconds`. */
export function signPublicMediaPath(secret: Buffer, id: string, now = new Date(), ttlSeconds = PUBLIC_MEDIA_TTL_SECONDS): string {
  const exp = Math.floor(now.getTime() / 1000) + ttlSeconds;
  return `/api/public-media/${encodeURIComponent(id)}?exp=${exp}&sig=${sign(secret, id, exp)}`;
}

/** Comprueba firma y vencimiento. No acepta enlaces que venzan más allá de la vigencia máxima. */
export function verifyPublicMediaSignature(secret: Buffer, id: string, exp: string | null, sig: string | null, now = new Date()): boolean {
  if (!exp || !sig || !/^\d{1,12}$/.test(exp)) return false;
  const expires = Number(exp);
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (expires < nowSeconds || expires > nowSeconds + PUBLIC_MEDIA_TTL_SECONDS) return false;
  const expected = Buffer.from(sign(secret, id, expires));
  const given = Buffer.from(sig);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/** Solo una URL https que no sea local sirve para que Instagram descargue la imagen. */
export function isPublicHttpsUrl(publicUrl: string | undefined): boolean {
  if (!publicUrl) return false;
  try {
    const url = new URL(publicUrl);
    return url.protocol === "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Acceso de los publicadores de redes a los medios: lee los bytes y, si la
 * instalación tiene una URL pública https, firma enlaces temporales.
 */
export function createMediaAccess(options: { mediaStore: MediaStore; publicUrl?: string | undefined; secret?: Buffer | undefined }): MediaAccess {
  const base = options.publicUrl?.replace(/\/+$/, "");
  const access: MediaAccess = {
    async read(id) {
      const { asset, body } = await options.mediaStore.read(id);
      return { bytes: new Uint8Array(body), contentType: asset.contentType, kind: asset.kind };
    },
  };
  if (base && options.secret && isPublicHttpsUrl(base)) {
    const secret = options.secret;
    access.publicUrl = (id) => `${base}${signPublicMediaPath(secret, id)}`;
  }
  return access;
}
