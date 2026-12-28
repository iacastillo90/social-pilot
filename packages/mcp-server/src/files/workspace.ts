import crypto from "node:crypto";
import { realpath as realpathCallback, type Dirent, type Stats } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

/**
 * Archivos de las carpetas que la persona eligió. Reglas:
 * - Toda ruta se resuelve a su lugar real y tiene que caer dentro de una carpeta elegida.
 * - Lo oculto (`.ssh`, `.env`, `.git`…) y los enlaces simbólicos no se leen ni se tocan.
 * - Crear nunca pisa un archivo; editar y borrar dejan la versión anterior en la papelera.
 */

export class FilesError extends Error {
  override name = "FilesError";
}

export type FileEntry = { path: string; type: "file" | "folder"; size?: number; modifiedAt?: string };
export type SearchHit = { path: string; line?: number; text?: string };
export type TrashEntry = { id: string; path: string; reason: "delete" | "edit"; at: string };

export const LIMITS = {
  /** Máximo que se lee para buscar, leer o editar un archivo. */
  fileBytes: 2 * 1024 * 1024,
  /** Caracteres por lectura; el conector corta un resultado en 20 000. */
  readChars: 15_000,
  writeChars: 200_000,
  listEntries: 100,
  hits: 50,
  visited: 50_000,
  searchMs: 15_000,
} as const;

const SKIPPED_FOLDERS = new Set(["node_modules", "$recycle.bin", "system volume information"]);
const TRASH_ID = /^\d{14}-[0-9a-f]{12}$/;

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function hasCode(error: unknown, ...codes: string[]): boolean {
  return codes.includes((error as NodeJS.ErrnoException | undefined)?.code ?? "");
}

async function statOrNull(target: string): Promise<Stats | null> {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR")) return null;
    throw error;
  }
}

/** `realpath` del sistema: en Windows también expande nombres cortos (`SSH~1`). */
const realpath = promisify(realpathCallback.native) as (target: string) => Promise<string>;

/** Sin mayúsculas ni tildes, para buscar "reunion" y encontrar "Reunión". */
function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/** Revisa las carpetas elegidas. Rechaza la raíz del disco, la carpeta personal entera y lo que contenga los datos del servidor. */
export async function resolveRoots(folders: readonly string[], stateDir: string, home = os.homedir()): Promise<string[]> {
  if (folders.length === 0) throw new FilesError("Indica al menos una carpeta.");
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  const state = await realpath(stateDir);
  const realHome = await realpath(home).catch(() => path.resolve(home));
  const roots: string[] = [];
  for (const folder of folders) {
    let real: string;
    try {
      real = await realpath(path.resolve(folder));
    } catch {
      throw new FilesError(`No existe la carpeta ${folder}.`);
    }
    if (!(await fs.stat(real)).isDirectory()) throw new FilesError(`${folder} no es una carpeta.`);
    if (path.dirname(real) === real) throw new FilesError(`${folder} es el disco entero: elige una carpeta concreta.`);
    if (isInside(real, realHome)) throw new FilesError(`${folder} abarca toda tu carpeta personal: elige una carpeta concreta, como Documentos.`);
    if (isInside(real, state) || isInside(state, real)) throw new FilesError(`${folder} se cruza con la carpeta donde se guardan la contraseña y la papelera.`);
    if (!roots.includes(real)) roots.push(real);
  }
  return roots;
}

export class FileWorkspace {
  private constructor(
    readonly roots: readonly string[],
    private readonly trashDir: string,
  ) {}

  static async open(options: { folders: readonly string[]; stateDir: string; home?: string }): Promise<FileWorkspace> {
    const roots = await resolveRoots(options.folders, options.stateDir, options.home);
    const trashDir = path.join(await realpath(options.stateDir), "trash");
    await fs.mkdir(trashDir, { recursive: true, mode: 0o700 });
    return new FileWorkspace(roots, trashDir);
  }

  /** Falla si una ruta ya real no está permitida. */
  private assertAllowed(real: string, asked: string): void {
    const root = this.roots.find((candidate) => isInside(candidate, real));
    if (root === undefined) throw new FilesError(`${asked} está fuera de las carpetas permitidas: ${this.roots.join(", ")}.`);
    const parts = path.relative(root, real).split(path.sep).filter(Boolean);
    if (parts.some((part) => part.startsWith("."))) throw new FilesError(`${asked} es un archivo o carpeta oculta: no se puede usar.`);
    // En Windows, `archivo.txt:otro` nombra un flujo escondido del archivo, no un archivo.
    if (process.platform === "win32" && parts.some((part) => /[:*?"<>|]/.test(part))) throw new FilesError(`${asked} no es un nombre válido.`);
  }

  /** Ruta real de lo pedido, exista o no. Una ruta relativa cuenta desde la primera carpeta que la tenga. */
  private async locate(asked: string): Promise<{ real: string; stats: Stats | null }> {
    if (!asked.trim() || asked.includes("\0")) throw new FilesError("Falta la ruta.");
    let target = asked;
    if (!path.isAbsolute(asked)) {
      target = path.resolve(this.roots[0]!, asked);
      for (const root of this.roots) {
        const option = path.resolve(root, asked);
        if (isInside(root, option) && (await statOrNull(option))) {
          target = option;
          break;
        }
      }
    }
    target = path.resolve(target);

    // El antecesor más cercano que existe se resuelve de verdad; lo que falta se agrega tal cual.
    let existing = path.dirname(target);
    const missing = [path.basename(target)].filter(Boolean);
    let base: string | undefined;
    while (base === undefined) {
      try {
        base = await realpath(existing);
      } catch (error) {
        if (!hasCode(error, "ENOENT", "ENOTDIR") || path.dirname(existing) === existing) throw new FilesError(`No se puede usar ${asked}.`);
        missing.unshift(path.basename(existing));
        existing = path.dirname(existing);
      }
    }
    let real = path.join(base, ...missing);
    // Primero el permiso: fuera de las carpetas no se dice ni siquiera si algo existe.
    this.assertAllowed(real, asked);
    const stats = await statOrNull(real);
    if (stats?.isSymbolicLink()) throw new FilesError(`${asked} es un enlace simbólico: no se puede usar.`);
    if (stats) {
      real = await realpath(real);
      this.assertAllowed(real, asked);
    }
    return { real, stats };
  }

  private async existingFile(asked: string): Promise<{ real: string; stats: Stats }> {
    const { real, stats } = await this.locate(asked);
    if (!stats) throw new FilesError(`No existe ${asked}.`);
    if (!stats.isFile()) throw new FilesError(`${asked} no es un archivo.`);
    return { real, stats };
  }

  private async readText(real: string, stats: Stats): Promise<string> {
    if (stats.size > LIMITS.fileBytes) throw new FilesError(`${real} es demasiado grande (más de 2 MB).`);
    const text = decodeText(await fs.readFile(real));
    if (text === undefined) throw new FilesError(`${real} no es un archivo de texto (UTF-8).`);
    return text;
  }

  async list(asked: string | undefined, offset = 0): Promise<{ entries: FileEntry[]; total: number }> {
    if (asked === undefined) {
      return { entries: this.roots.map((root) => ({ path: root, type: "folder" as const })), total: this.roots.length };
    }
    const { real, stats } = await this.locate(asked);
    if (!stats) throw new FilesError(`No existe ${asked}.`);
    if (!stats.isDirectory()) throw new FilesError(`${asked} no es una carpeta.`);
    const visible = (await fs.readdir(real, { withFileTypes: true }))
      .filter((entry) => !entry.name.startsWith(".") && (entry.isFile() || entry.isDirectory()))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    const entries = await Promise.all(
      visible.slice(offset, offset + LIMITS.listEntries).map(async (entry): Promise<FileEntry> => {
        const full = path.join(real, entry.name);
        if (entry.isDirectory()) return { path: full, type: "folder" };
        const info = await statOrNull(full);
        return { path: full, type: "file", ...(info ? { size: info.size, modifiedAt: info.mtime.toISOString() } : {}) };
      }),
    );
    return { entries, total: visible.length };
  }

  async read(asked: string, offset = 0): Promise<{ path: string; text: string; total: number; next?: number }> {
    const { real, stats } = await this.existingFile(asked);
    const text = await this.readText(real, stats);
    const end = offset + LIMITS.readChars;
    return { path: real, text: text.slice(offset, end), total: text.length, ...(end < text.length ? { next: end } : {}) };
  }

  /** Busca un texto en los nombres o dentro de los archivos de texto. `partial` avisa que no se llegó a mirar todo. */
  async search(input: { query: string; where: "name" | "content"; folder?: string | undefined }): Promise<{ hits: SearchHit[]; partial: boolean }> {
    const needle = fold(input.query.trim());
    if (!needle) throw new FilesError("Falta el texto a buscar.");
    const pending = [...this.roots];
    if (input.folder !== undefined) {
      const { real, stats } = await this.locate(input.folder);
      if (!stats?.isDirectory()) throw new FilesError(`No existe la carpeta ${input.folder}.`);
      pending.splice(0, pending.length, real);
    }
    const hits: SearchHit[] = [];
    const deadline = Date.now() + LIMITS.searchMs;
    let visited = 0;
    let partial = false;
    for (let folder = pending.shift(); folder !== undefined; folder = pending.shift()) {
      let entries: Dirent[];
      try {
        entries = await fs.readdir(folder, { withFileTypes: true });
      } catch {
        partial = true;
        continue;
      }
      for (const entry of entries) {
        if (entry.name.startsWith(".") || SKIPPED_FOLDERS.has(entry.name.toLowerCase())) continue;
        if (hits.length >= LIMITS.hits || visited >= LIMITS.visited || Date.now() > deadline) return { hits, partial: true };
        visited += 1;
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) pending.push(full);
        if (!entry.isFile() && !entry.isDirectory()) continue;
        if (input.where === "name") {
          if (fold(entry.name).includes(needle)) hits.push({ path: full });
        } else if (entry.isFile()) {
          const result = await matchContent(full, needle);
          if (result === "unread") partial = true;
          else if (result) hits.push({ path: full, ...result });
        }
      }
    }
    return { hits, partial };
  }

  async create(asked: string, content: string): Promise<string> {
    const { real, stats } = await this.locate(asked);
    if (stats) throw new FilesError(`Ya existe ${asked}: no se pisó.`);
    await fs.mkdir(path.dirname(real), { recursive: true });
    try {
      await fs.writeFile(real, content, { encoding: "utf8", flag: "wx" });
    } catch (error) {
      if (hasCode(error, "EEXIST")) throw new FilesError(`Ya existe ${asked}: no se pisó.`);
      throw error;
    }
    return real;
  }

  /** Cambia un fragmento que tiene que aparecer una sola vez, y guarda la versión anterior en la papelera. */
  async edit(asked: string, oldText: string, newText: string): Promise<{ path: string; trashId: string }> {
    const { real, stats } = await this.existingFile(asked);
    const before = await this.readText(real, stats);
    let from = oldText;
    let to = newText;
    // Archivos de Windows: el modelo manda saltos simples y el archivo los tiene dobles.
    if (before.includes("\r\n") && !before.includes(from)) {
      from = from.replace(/\r?\n/g, "\r\n");
      to = to.replace(/\r?\n/g, "\r\n");
    }
    const at = before.indexOf(from);
    if (!from || at === -1) throw new FilesError(`El texto a cambiar no está en ${asked}. No se cambió nada.`);
    if (before.indexOf(from, at + 1) !== -1) throw new FilesError(`El texto a cambiar aparece más de una vez en ${asked}. No se cambió nada.`);
    const after = before.slice(0, at) + to + before.slice(at + from.length);
    const trashId = await this.toTrash(real, "edit");
    const temp = path.join(path.dirname(real), `.${crypto.randomBytes(6).toString("hex")}.tmp`);
    try {
      await fs.writeFile(temp, after, { encoding: "utf8", flag: "wx", mode: stats.mode });
      await fs.rename(temp, real);
    } catch (error) {
      await fs.rm(temp, { force: true });
      await fs.rm(path.join(this.trashDir, trashId), { recursive: true, force: true });
      throw error;
    }
    return { path: real, trashId };
  }

  async remove(asked: string): Promise<{ path: string; trashId: string }> {
    const { real } = await this.existingFile(asked);
    const trashId = await this.toTrash(real, "delete");
    try {
      await fs.unlink(real);
    } catch (error) {
      await fs.rm(path.join(this.trashDir, trashId), { recursive: true, force: true });
      throw error;
    }
    return { path: real, trashId };
  }

  /** Copia a la papelera (que puede estar en otro disco) y anota de dónde salió. */
  private async toTrash(real: string, reason: TrashEntry["reason"]): Promise<string> {
    const at = new Date().toISOString();
    const id = `${at.replace(/\D/g, "").slice(0, 14)}-${crypto.randomBytes(6).toString("hex")}`;
    const dir = path.join(this.trashDir, id);
    await fs.mkdir(dir, { mode: 0o700 });
    try {
      await fs.copyFile(real, path.join(dir, "data"));
      await fs.writeFile(path.join(dir, "meta.json"), JSON.stringify({ id, path: real, reason, at } satisfies TrashEntry), { mode: 0o600 });
    } catch (error) {
      await fs.rm(dir, { recursive: true, force: true });
      throw error;
    }
    return id;
  }

  /** Lo que hay en la papelera, de lo más nuevo a lo más viejo. */
  async trash(): Promise<TrashEntry[]> {
    const ids = (await fs.readdir(this.trashDir)).filter((id) => TRASH_ID.test(id)).sort().reverse();
    const entries: TrashEntry[] = [];
    for (const id of ids) {
      const entry = await this.trashEntry(id);
      // Lo que salió de una carpeta que ya no está permitida no se muestra.
      if (entry && this.roots.some((root) => isInside(root, entry.path))) entries.push(entry);
      if (entries.length >= LIMITS.hits) break;
    }
    return entries;
  }

  private async trashEntry(id: string): Promise<TrashEntry | undefined> {
    try {
      return JSON.parse(await fs.readFile(path.join(this.trashDir, id, "meta.json"), "utf8")) as TrashEntry;
    } catch (error) {
      if (hasCode(error, "ENOENT") || error instanceof SyntaxError) return undefined;
      throw error;
    }
  }

  /** Devuelve un archivo a su lugar. Si se había editado, la versión actual pasa a la papelera. */
  async restore(id: string, expectedPath: string): Promise<{ path: string; trashId?: string }> {
    const entry = TRASH_ID.test(id) ? await this.trashEntry(id) : undefined;
    if (!entry) throw new FilesError(`No hay nada en la papelera con el id ${id}.`);
    if (entry.path !== expectedPath) throw new FilesError(`El id ${id} es de ${entry.path}, no de ${expectedPath}.`);
    const { real, stats } = await this.locate(entry.path);
    if (stats && (entry.reason === "delete" || !stats.isFile())) throw new FilesError(`Ya existe ${entry.path}: no se pisó.`);
    const data = path.join(this.trashDir, id, "data");
    const trashId = stats ? await this.toTrash(real, "edit") : undefined;
    await fs.mkdir(path.dirname(real), { recursive: true });
    await fs.copyFile(data, real, stats ? 0 : fs.constants.COPYFILE_EXCL);
    await fs.rm(path.join(this.trashDir, id), { recursive: true, force: true });
    return { path: real, ...(trashId ? { trashId } : {}) };
  }
}

function decodeText(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Primera línea que contiene el texto; `unread` si el archivo no se pudo mirar entero. */
async function matchContent(file: string, needle: string): Promise<{ line: number; text: string } | "unread" | undefined> {
  let text: string | undefined;
  try {
    if ((await fs.stat(file)).size > LIMITS.fileBytes) return "unread";
    text = decodeText(await fs.readFile(file));
  } catch {
    return "unread";
  }
  if (text === undefined) return undefined;
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((line) => fold(line).includes(needle));
  return index === -1 ? undefined : { line: index + 1, text: lines[index]!.trim().slice(0, 200) };
}
