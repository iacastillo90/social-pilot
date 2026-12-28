import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createFilesServer } from "../src/files/server.js";
import { FileWorkspace } from "../src/files/workspace.js";
import { startMcpHttpServer, type RunningMcpHttpServer } from "../src/http.js";

let base: string;
let root: string;
let outside: string;
let files: FileWorkspace;

const open = (folders: string[], home = path.join(base, "home")) => FileWorkspace.open({ folders, stateDir: path.join(base, "state"), home });
const put = async (name: string, content: string | Buffer) => {
  const file = path.join(root, name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
};

beforeEach(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "files-test-")));
  root = path.join(base, "docs");
  outside = path.join(base, "privado");
  await Promise.all([root, outside, path.join(base, "home")].map((dir) => fs.mkdir(dir)));
  await fs.writeFile(path.join(outside, "secreto.txt"), "clave");
  files = await open([root]);
});
afterEach(() => fs.rm(base, { recursive: true, force: true }));

describe("carpetas permitidas", () => {
  it("rechaza el disco entero, la carpeta personal y la carpeta de la contraseña", async () => {
    await expect(open([path.parse(base).root])).rejects.toThrow(/disco entero/);
    await expect(open([root], root)).rejects.toThrow(/carpeta personal/);
    await expect(open([base])).rejects.toThrow(/carpeta personal|contraseña/);
    await expect(open([path.join(base, "state")])).rejects.toThrow(/contraseña/);
    await expect(open([])).rejects.toThrow(/al menos una/);
    await expect(open([path.join(base, "nada")])).rejects.toThrow(/No existe/);
  });

  it("no sale de la carpeta con .., rutas absolutas ni una carpeta de nombre parecido", async () => {
    const secret = path.join(outside, "secreto.txt");
    await fs.mkdir(`${root}-otro`);
    for (const asked of [secret, "../privado/secreto.txt", path.join(root, "..", "privado", "secreto.txt"), path.join(`${root}-otro`, "a.txt")]) {
      await expect(files.read(asked)).rejects.toThrow(/fuera de las carpetas/);
      await expect(files.create(asked, "x")).rejects.toThrow(/fuera de las carpetas/);
      await expect(files.remove(asked)).rejects.toThrow(/fuera de las carpetas/);
    }
    expect(await fs.readFile(secret, "utf8")).toBe("clave");
  });

  it("no usa archivos ni carpetas ocultas", async () => {
    await put(".env", "TOKEN=clave");
    await put(".ssh/id", "clave");
    await expect(files.read(".env")).rejects.toThrow(/oculta/);
    await expect(files.read(path.join(".ssh", "id"))).rejects.toThrow(/oculta/);
    await expect(files.create(".bashrc", "x")).rejects.toThrow(/oculta/);
    expect((await files.list(root)).entries).toEqual([]);
    expect((await files.search({ query: "clave", where: "content" })).hits).toEqual([]);
  });

  it("no sigue enlaces que salen de la carpeta", async () => {
    // "junction" no pide permisos de administrador en Windows.
    await fs.symlink(outside, path.join(root, "enlace"), "junction");
    await expect(files.read(path.join("enlace", "secreto.txt"))).rejects.toThrow(/fuera de las carpetas/);
    await expect(files.create(path.join("enlace", "nuevo", "a.txt"), "x")).rejects.toThrow(/fuera de las carpetas/);
    await expect(files.list("enlace")).rejects.toThrow(/enlace simbólico/);
    expect((await files.search({ query: "secreto", where: "name" })).hits).toEqual([]);
    expect(await fs.readdir(outside)).toEqual(["secreto.txt"]);
  });
});

describe("buscar y leer", () => {
  it("busca por nombre y por contenido sin mirar mayúsculas ni tildes", async () => {
    const note = await put("notas/Reunión.md", "uno\nEl Presupuesto está listo\n");
    await put("foto.bin", Buffer.from([0, 1, 2]));
    expect((await files.search({ query: "reunion", where: "name" })).hits).toEqual([{ path: note }]);
    expect(await files.search({ query: "PRESUPUESTO ESTA", where: "content" })).toEqual({
      hits: [{ path: note, line: 2, text: "El Presupuesto está listo" }],
      partial: false,
    });
  });

  it("avisa que la búsqueda quedó incompleta si hay un archivo demasiado grande", async () => {
    await put("grande.txt", "a".repeat(2 * 1024 * 1024 + 1));
    expect(await files.search({ query: "zzz", where: "content" })).toEqual({ hits: [], partial: true });
  });

  it("lee por partes y rechaza lo que no es texto", async () => {
    await put("largo.txt", "a".repeat(15_000) + "fin");
    const first = await files.read("largo.txt");
    expect(first.next).toBe(15_000);
    expect((await files.read("largo.txt", first.next)).text).toBe("fin");
    await put("foto.bin", Buffer.from([0, 1, 2]));
    await expect(files.read("foto.bin")).rejects.toThrow(/no es un archivo de texto/);
  });
});

describe("crear, editar y borrar", () => {
  it("crea con sus carpetas y nunca pisa", async () => {
    const created = await files.create(path.join("a", "b", "c.txt"), "hola");
    expect(await fs.readFile(created, "utf8")).toBe("hola");
    await expect(files.create(created, "otra")).rejects.toThrow(/Ya existe/);
    expect(await fs.readFile(created, "utf8")).toBe("hola");
  });

  it("edita un fragmento único, respeta los saltos de Windows y permite volver atrás", async () => {
    const file = await put("a.txt", "uno\r\ndos\r\ntres\r\n");
    const { trashId } = await files.edit(file, "uno\ndos", "1\n2");
    expect(await fs.readFile(file, "utf8")).toBe("1\r\n2\r\ntres\r\n");
    const restored = await files.restore(trashId, file);
    expect(await fs.readFile(file, "utf8")).toBe("uno\r\ndos\r\ntres\r\n");
    // Lo que había antes de recuperar tampoco se pierde.
    expect((await files.trash()).map((e) => e.id)).toEqual([restored.trashId]);
    expect(await fs.readdir(root)).toEqual(["a.txt"]);
  });

  it("no edita si el texto falta o se repite", async () => {
    const file = await put("a.txt", "x x");
    await expect(files.edit(file, "x", "y")).rejects.toThrow(/más de una vez/);
    await expect(files.edit(file, "z", "y")).rejects.toThrow(/no está/);
    expect(await fs.readFile(file, "utf8")).toBe("x x");
    expect(await files.trash()).toEqual([]);
  });

  it("borrar manda a la papelera y se recupera sin pisar", async () => {
    const file = await put("a.bin", Buffer.from([0, 255, 1]));
    const { trashId } = await files.remove(file);
    await expect(fs.access(file)).rejects.toThrow();
    expect(await files.trash()).toMatchObject([{ id: trashId, path: file, reason: "delete" }]);
    await fs.writeFile(file, "nuevo");
    await expect(files.restore(trashId, file)).rejects.toThrow(/Ya existe/);
    await fs.rm(file);
    await expect(files.restore(trashId, path.join(root, "otro.bin"))).rejects.toThrow(/es de/);
    await files.restore(trashId, file);
    expect([...(await fs.readFile(file))]).toEqual([0, 255, 1]);
    expect(await files.trash()).toEqual([]);
  });

  it("no borra carpetas ni acepta un id de papelera inventado", async () => {
    await put("carpeta/a.txt", "x");
    await expect(files.remove("carpeta")).rejects.toThrow(/no es un archivo/);
    await expect(files.restore("../../privado", "x")).rejects.toThrow(/No hay nada/);
  });
});

describe("servidor MCP de archivos", () => {
  let running: RunningMcpHttpServer;
  let client: Client | undefined;
  const connect = async (token?: string) => {
    client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${running.port}/mcp`), {
        requestInit: { headers: token ? { Authorization: `Bearer ${token}` } : {} },
      }) as Parameters<Client["connect"]>[0],
    );
    return client;
  };
  beforeEach(async () => {
    running = await startMcpHttpServer(undefined, { port: 0, authToken: "token-de-prueba-123", createServer: () => createFilesServer(files) });
  });
  afterEach(async () => {
    await client?.close().catch(() => undefined);
    await running.close();
  });

  it("no responde sin la contraseña", async () => {
    await expect(connect()).rejects.toThrow();
  });

  it("solo marca como lectura lo que no cambia nada, así el resto pasa por la cola", async () => {
    const { tools } = await (await connect("token-de-prueba-123")).listTools();
    expect(tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name).sort()).toEqual(["file_read", "files_list", "files_search", "trash_list"]);
    expect(tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name).sort()).toEqual(["file_create", "file_delete", "file_edit", "trash_restore"]);
  });

  it("ejecuta por MCP y devuelve los rechazos como error", async () => {
    const mcp = await connect("token-de-prueba-123");
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await mcp.callTool({ name, arguments: args });
      return { isError: result.isError === true, text: (result.content as { text: string }[])[0]!.text };
    };
    const file = path.join(root, "nota.txt");
    expect((await call("files_list", {})).text).toBe(`[carpeta] ${root}`);
    expect(await call("file_create", { path: file, content: "hola" })).toEqual({ isError: false, text: `Creado: ${file}` });
    expect((await call("files_list", { path: root })).text).toContain(`${file} (4 bytes`);
    expect((await call("file_edit", { path: file, oldText: "hola", newText: "chau" })).text).toContain("papelera");
    expect((await call("file_read", { path: file })).text).toBe("chau");
    expect((await call("files_search", { query: "chau", where: "content" })).text).toBe(`${file}:1: chau`);
    expect((await call("file_delete", { path: file })).isError).toBe(false);
    const id = (await call("trash_list", {})).text.split(" · ")[0];
    expect((await call("trash_restore", { id, path: file })).text).toBe(`Recuperado: ${file}.`);
    expect((await call("file_read", { path: path.join(outside, "secreto.txt") })).isError).toBe(true);
    expect((await call("file_delete", { path: file, confirm: true })).isError).toBe(true);
  });
});
