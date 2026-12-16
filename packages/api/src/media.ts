import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";

import { Client } from "minio";

import { loadConfig, readJsonFile, withFileLock, writeJsonFile } from "@social-pilot/core";

export const MEDIA_KINDS = ["cv", "profile_photo", "post_image", "post_video"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export type MediaBackend = "file" | "minio";

export type MediaAsset = {
  id: string;
  kind: MediaKind;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
  createdAt: string;
  backend: MediaBackend;
};

export type NewMedia = {
  kind: MediaKind;
  filename: string;
  contentType: string;
  body: Buffer;
};

export interface MediaStore {
  readonly mode: MediaBackend;
  save(input: NewMedia): Promise<MediaAsset>;
  list(kind?: MediaKind): Promise<MediaAsset[]>;
  get(id: string): Promise<MediaAsset | undefined>;
  read(id: string): Promise<{ asset: MediaAsset; body: Buffer }>;
  remove(id: string): Promise<boolean>;
}

export class MediaError extends Error {
  constructor(
    readonly status: number,
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message);
  }
}

/** 20 MB: suficiente para un CV con imágenes o una foto de perfil sin exponer al servidor. */
export const MAX_MEDIA_BYTES = 20 * 1024 * 1024;

/** 64 MB: el tope de TikTok para subir un video en un solo bloque. */
export const MAX_VIDEO_BYTES = 64 * 1024 * 1024;

/** Tamaño máximo de un archivo según su tipo. */
export function maxBytesFor(kind: MediaKind): number {
  return kind === "post_video" ? MAX_VIDEO_BYTES : MAX_MEDIA_BYTES;
}

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const ALLOWED_TYPES: Record<MediaKind, readonly string[]> = {
  cv: ["application/pdf", DOCX, "text/plain", "text/markdown"],
  profile_photo: ["image/jpeg", "image/png", "image/webp"],
  // La Images API de LinkedIn publica JPEG o PNG; no acepta webp.
  post_image: ["image/jpeg", "image/png"],
  // TikTok acepta MP4, MOV y WebM.
  post_video: ["video/mp4", "video/quicktime", "video/webm"],
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

type BinaryKind = "pdf" | "jpeg" | "png" | "webp" | "zip" | "isobmff" | "webm" | "unknown";

function detectBinary(body: Buffer): BinaryKind {
  if (body.length >= 4 && body.subarray(0, 4).toString("latin1") === "%PDF") return "pdf";
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return "jpeg";
  if (body.length >= 8 && body.subarray(0, 8).equals(PNG_SIGNATURE)) return "png";
  if (
    body.length >= 12 &&
    body.subarray(0, 4).toString("latin1") === "RIFF" &&
    body.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "webp";
  }
  if (body.length >= 4 && body[0] === 0x50 && body[1] === 0x4b && body[2] === 0x03 && body[3] === 0x04) return "zip";
  // MP4 y MOV comparten el contenedor ISO-BMFF: la caja "ftyp" va en el byte 4.
  if (body.length >= 12 && body.subarray(4, 8).toString("latin1") === "ftyp") return "isobmff";
  if (body.length >= 4 && body[0] === 0x1a && body[1] === 0x45 && body[2] === 0xdf && body[3] === 0xa3) return "webm";
  return "unknown";
}

const CONTROL_CHARS = Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)).join("") + String.fromCharCode(127);
const CONTROL_RE = new RegExp(`[${CONTROL_CHARS}]`, "g");

function looksLikeText(body: Buffer): boolean {
  if (body.includes(0)) return false;
  const decoded = body.toString("utf-8");
  return Buffer.from(decoded, "utf-8").equals(body);
}

function sanitizeFilename(filename: string): string {
  const base = filename.replace(/\\/g, "/").split("/").pop() ?? "";
  const clean = base.replace(CONTROL_RE, "").trim();
  if (clean === "") throw new MediaError(400, "File name is required");
  return clean.slice(0, 180);
}

function normalizeType(contentType: string): string {
  return contentType.split(";")[0]?.trim().toLowerCase() ?? "";
}

function assertMedia(input: NewMedia): { asset: MediaAsset; body: Buffer } {
  if (!MEDIA_KINDS.includes(input.kind)) {
    throw new MediaError(400, `Unsupported media kind: ${String(input.kind)}`);
  }
  const contentType = normalizeType(input.contentType);
  if (!ALLOWED_TYPES[input.kind].includes(contentType)) {
    throw new MediaError(415, `${contentType || "Unknown file type"} is not allowed for ${input.kind}`);
  }
  if (input.body.length === 0) {
    throw new MediaError(400, "The file is empty");
  }
  const maxBytes = maxBytesFor(input.kind);
  if (input.body.length > maxBytes) {
    throw new MediaError(413, `The file exceeds ${Math.round(maxBytes / 1024 / 1024)} MB`);
  }

  const detected = detectBinary(input.body);
  if (contentType === "application/pdf" && detected !== "pdf") {
    throw new MediaError(400, "The file does not look like a PDF");
  }
  if (contentType === DOCX && detected !== "zip") {
    throw new MediaError(400, "The file does not look like a DOCX document");
  }
  if (contentType.startsWith("image/")) {
    const expected: Partial<Record<string, BinaryKind>> = { "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp" };
    if (detected !== expected[contentType]) {
      throw new MediaError(400, `The file does not look like ${contentType}`);
    }
  }
  if (contentType.startsWith("video/")) {
    const expected = contentType === "video/webm" ? "webm" : "isobmff";
    if (detected !== expected) {
      throw new MediaError(400, `The file does not look like ${contentType}`);
    }
  }
  if (contentType.startsWith("text/") && (detected !== "unknown" || !looksLikeText(input.body))) {
    throw new MediaError(400, "The text file is not valid UTF-8 text");
  }

  return {
    asset: {
      id: crypto.randomUUID(),
      kind: input.kind,
      filename: sanitizeFilename(input.filename),
      contentType,
      size: input.body.length,
      sha256: crypto.createHash("sha256").update(input.body).digest("hex"),
      createdAt: new Date().toISOString(),
      backend: "file",
    },
    body: input.body,
  };
}

function isMediaAsset(value: unknown): value is MediaAsset {
  if (!value || typeof value !== "object") return false;
  const raw = value as Record<string, unknown>;
  return (
    typeof raw.id === "string" &&
    MEDIA_KINDS.includes(raw.kind as MediaKind) &&
    typeof raw.filename === "string" &&
    typeof raw.contentType === "string" &&
    typeof raw.size === "number" &&
    typeof raw.sha256 === "string" &&
    typeof raw.createdAt === "string" &&
    (raw.backend === "file" || raw.backend === "minio")
  );
}

/** Índice de metadatos compartido por el almacenamiento local y MinIO. */
class MediaCatalog {
  private readonly filePath: string;

  constructor(storageDir: string) {
    this.filePath = path.join(storageDir, "media.json");
  }

  private async read(): Promise<MediaAsset[]> {
    const raw = await readJsonFile<unknown>(this.filePath, []);
    if (!Array.isArray(raw)) return [];
    const assets = raw.filter(isMediaAsset);
    return assets.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async list(kind?: MediaKind): Promise<MediaAsset[]> {
    const assets = await this.read();
    return kind ? assets.filter((asset) => asset.kind === kind) : assets;
  }

  async get(id: string): Promise<MediaAsset | undefined> {
    return (await this.read()).find((asset) => asset.id === id);
  }

  async add(asset: MediaAsset): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const assets = await this.read();
      assets.push(asset);
      await writeJsonFile(this.filePath, assets);
    });
  }

  async remove(id: string): Promise<MediaAsset | undefined> {
    return withFileLock(this.filePath, async () => {
      const assets = await this.read();
      const index = assets.findIndex((asset) => asset.id === id);
      if (index === -1) return undefined;
      const [removed] = assets.splice(index, 1);
      await writeJsonFile(this.filePath, assets);
      return removed;
    });
  }
}

class FileMediaStore implements MediaStore {
  readonly mode = "file" as const;
  private readonly catalog: MediaCatalog;
  private readonly objectsDir: string;

  constructor(storageDir: string) {
    this.catalog = new MediaCatalog(storageDir);
    this.objectsDir = path.join(storageDir, "media");
  }

  private objectPath(id: string): string {
    return path.join(this.objectsDir, id);
  }

  async save(input: NewMedia): Promise<MediaAsset> {
    const { asset, body } = assertMedia(input);
    await fs.mkdir(this.objectsDir, { recursive: true });
    const target = this.objectPath(asset.id);
    const temp = `${target}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temp, body);
    await fs.rename(temp, target);
    try {
      await this.catalog.add(asset);
    } catch (error) {
      await fs.rm(target, { force: true });
      throw error;
    }
    return asset;
  }

  async list(kind?: MediaKind): Promise<MediaAsset[]> {
    return this.catalog.list(kind);
  }

  async get(id: string): Promise<MediaAsset | undefined> {
    return this.catalog.get(id);
  }

  async read(id: string): Promise<{ asset: MediaAsset; body: Buffer }> {
    const asset = await this.catalog.get(id);
    if (!asset) throw new MediaError(404, "Media not found");
    try {
      return { asset, body: await fs.readFile(this.objectPath(id)) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new MediaError(404, "Media not found");
      throw error;
    }
  }

  async remove(id: string): Promise<boolean> {
    const asset = await this.catalog.remove(id);
    if (!asset) return false;
    await fs.rm(this.objectPath(id), { force: true });
    return true;
  }
}

export type MinioLike = Pick<Client, "putObject" | "getObject" | "removeObject" | "bucketExists" | "makeBucket">;

export { FileMediaStore };

export type MinioMediaOptions = {
  client: MinioLike;
  bucket: string;
  storageDir: string;
};

function streamToBuffer(stream: Readable, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    stream.on("data", (chunk: Buffer | string) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buffer.length;
      if (size > maxBytes) {
        stream.destroy();
        reject(new MediaError(413, "Stored media is larger than the allowed limit"));
        return;
      }
      chunks.push(buffer);
    });
    stream.on("error", reject);
    stream.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

class MinioMediaStore implements MediaStore {
  readonly mode = "minio" as const;
  private readonly catalog: MediaCatalog;
  private readonly client: MinioLike;
  private readonly bucket: string;
  private bucketReady: Promise<void> | undefined;

  constructor(options: MinioMediaOptions) {
    this.catalog = new MediaCatalog(options.storageDir);
    this.client = options.client;
    this.bucket = options.bucket;
  }

  private async ensureBucket(): Promise<void> {
    this.bucketReady ??= (async () => {
      const exists = await this.client.bucketExists(this.bucket);
      if (!exists) await this.client.makeBucket(this.bucket);
    })();
    try {
      await this.bucketReady;
    } catch (error) {
      this.bucketReady = undefined;
      throw new MediaError(502, "Media storage is unavailable. Check the MinIO connection.", error);
    }
  }

  async save(input: NewMedia): Promise<MediaAsset> {
    const { asset, body } = assertMedia(input);
    await this.ensureBucket();
    const stored = { ...asset, backend: this.mode };
    try {
      await this.client.putObject(this.bucket, asset.id, body, body.length, {
        "Content-Type": asset.contentType,
        "X-Amz-Meta-Sha256": asset.sha256,
      });
    } catch (error) {
      throw new MediaError(502, "Could not store the file in MinIO.", error);
    }
    try {
      await this.catalog.add(stored);
    } catch (error) {
      await this.client.removeObject(this.bucket, asset.id).catch(() => undefined);
      throw error;
    }
    return stored;
  }

  async list(kind?: MediaKind): Promise<MediaAsset[]> {
    return this.catalog.list(kind);
  }

  async get(id: string): Promise<MediaAsset | undefined> {
    return this.catalog.get(id);
  }

  async read(id: string): Promise<{ asset: MediaAsset; body: Buffer }> {
    const asset = await this.catalog.get(id);
    if (!asset) throw new MediaError(404, "Media not found");
    await this.ensureBucket();
    try {
      const stream = await this.client.getObject(this.bucket, id);
      return { asset, body: await streamToBuffer(stream, maxBytesFor(asset.kind)) };
    } catch (error) {
      if (error instanceof MediaError) throw error;
      throw new MediaError(502, "Could not read the file from MinIO.", error);
    }
  }

  async remove(id: string): Promise<boolean> {
    const asset = await this.catalog.remove(id);
    if (!asset) return false;
    await this.ensureBucket();
    await this.client.removeObject(this.bucket, id);
    return true;
  }
}

export type MediaStoreOptions = {
  storageDir?: string;
  env?: NodeJS.ProcessEnv;
  /** Solo para tests o para inyectar un cliente ya configurado. */
  minioClient?: MinioLike;
};

/**
 * MinIO si hay configuración explícita; si no, disco local.
 * La elección se informa al arrancar para que el operador sepa dónde quedan los archivos.
 */
export function createMediaStore(options: MediaStoreOptions = {}): MediaStore {
  const env = options.env ?? process.env;
  const storageDir = options.storageDir ?? loadConfig().storageDir;
  const endpoint = env.MINIO_ENDPOINT?.trim();
  if (!endpoint) return new FileMediaStore(storageDir);

  const accessKey = env.MINIO_ACCESS_KEY?.trim();
  const secretKey = env.MINIO_SECRET_KEY?.trim();
  if (!accessKey || !secretKey) {
    throw new Error("MINIO_ENDPOINT is set but MINIO_ACCESS_KEY or MINIO_SECRET_KEY is missing");
  }
  const port = Number(env.MINIO_PORT ?? "9000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid MINIO_PORT: ${env.MINIO_PORT ?? ""}`);
  }
  const useSSL = (env.MINIO_USE_SSL ?? "false").toLowerCase() === "true";
  const bucket = env.MINIO_BUCKET?.trim() || "social-pilot";
  const client = options.minioClient ?? new Client({ endPoint: endpoint, port, useSSL, accessKey, secretKey });
  return new MinioMediaStore({ client, bucket, storageDir });
}
