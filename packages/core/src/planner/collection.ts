import crypto from "node:crypto";
import path from "node:path";

import type { z } from "zod";

import { readJsonFile, withFileLock, writeJsonFile } from "../storage/index.js";

export class PlannerNotFoundError extends Error {
  constructor(
    readonly kind: string,
    readonly id: string,
  ) {
    super(`No existe ${kind}: ${id}`);
    this.name = "PlannerNotFoundError";
  }
}

type FileShape<T> = { version: 1; items: T[] };

/**
 * Lista de registros en un archivo JSON del almacenamiento. Cada cambio toma un
 * lock entre procesos (API, MCP por HTTP, voz) y escribe de forma atómica. Un
 * registro que no cumple el esquema se descarta al leer en vez de romper todo.
 */
export class JsonCollection<T extends { id: string }> {
  readonly filePath: string;

  constructor(
    storageDir: string,
    fileName: string,
    private readonly schema: z.ZodType<T, unknown>,
    private readonly kind: string,
    private readonly maxItems = 2000,
  ) {
    this.filePath = path.join(storageDir, "assistant", fileName);
  }

  static newId(prefix: string): string {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  }

  async list(): Promise<T[]> {
    return this.read();
  }

  async get(id: string): Promise<T | undefined> {
    return (await this.read()).find((item) => item.id === id);
  }

  async require(id: string): Promise<T> {
    const item = await this.get(id);
    if (!item) throw new PlannerNotFoundError(this.kind, id);
    return item;
  }

  async insert(item: T): Promise<T> {
    const parsed = this.schema.parse(item);
    await this.mutate((items) => {
      items.push(parsed);
      // Si se pasa del máximo, se van los más viejos.
      if (items.length > this.maxItems) items.splice(0, items.length - this.maxItems);
    });
    return parsed;
  }

  /** Inserta solo si ningún registro cumple `exists`, en la misma escritura. Devuelve null si ya había uno. */
  async insertUnless(exists: (item: T) => boolean, item: T): Promise<T | null> {
    const parsed = this.schema.parse(item);
    let inserted = false;
    await this.mutate((items) => {
      if (items.some(exists)) return;
      items.push(parsed);
      if (items.length > this.maxItems) items.splice(0, items.length - this.maxItems);
      inserted = true;
    });
    return inserted ? parsed : null;
  }

  /** Reemplaza el registro con ese id, o lo agrega si no existe. */
  async upsert(item: T): Promise<T> {
    const parsed = this.schema.parse(item);
    await this.mutate((items) => {
      const index = items.findIndex((current) => current.id === parsed.id);
      if (index >= 0) items[index] = parsed;
      else {
        items.push(parsed);
        if (items.length > this.maxItems) items.splice(0, items.length - this.maxItems);
      }
    });
    return parsed;
  }

  async update(id: string, change: (item: T) => T): Promise<T> {
    let result: T | undefined;
    await this.mutate((items) => {
      const index = items.findIndex((item) => item.id === id);
      if (index < 0) throw new PlannerNotFoundError(this.kind, id);
      result = this.schema.parse(change(items[index] as T));
      items[index] = result;
    });
    return result as T;
  }

  /** Cambia varios registros en una sola escritura. Devuelve los que cambiaron. */
  async updateWhere(match: (item: T) => boolean, change: (item: T) => T): Promise<T[]> {
    const changed: T[] = [];
    await this.mutate((items) => {
      for (let i = 0; i < items.length; i++) {
        const item = items[i] as T;
        if (!match(item)) continue;
        const next = this.schema.parse(change(item));
        items[i] = next;
        changed.push(next);
      }
    });
    return changed;
  }

  async remove(id: string): Promise<T> {
    let removed: T | undefined;
    await this.mutate((items) => {
      const index = items.findIndex((item) => item.id === id);
      if (index < 0) throw new PlannerNotFoundError(this.kind, id);
      [removed] = items.splice(index, 1);
    });
    return removed as T;
  }

  async removeWhere(match: (item: T) => boolean): Promise<number> {
    let count = 0;
    await this.mutate((items) => {
      for (let i = items.length - 1; i >= 0; i--) {
        if (match(items[i] as T)) {
          items.splice(i, 1);
          count++;
        }
      }
    });
    return count;
  }

  private async read(): Promise<T[]> {
    const data = await readJsonFile<Partial<FileShape<unknown>>>(this.filePath, { version: 1, items: [] });
    const items = Array.isArray(data.items) ? data.items : [];
    const valid: T[] = [];
    for (const item of items) {
      const parsed = this.schema.safeParse(item);
      if (parsed.success) valid.push(parsed.data);
    }
    return valid;
  }

  private async mutate(fn: (items: T[]) => void): Promise<void> {
    await withFileLock(this.filePath, async () => {
      const items = await this.read();
      fn(items);
      await writeJsonFile(this.filePath, { version: 1, items } satisfies FileShape<T>);
    });
  }
}
