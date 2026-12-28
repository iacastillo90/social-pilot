import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { FilesError, LIMITS, type FileWorkspace } from "./workspace.js";

const READ = { readOnlyHint: true, openWorldHint: false } as const;
const CREATE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const CHANGE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;

const filePath = z.string().min(1).max(1000).describe("Ruta del archivo, tal como la devuelven files_list o files_search");
const offset = z.number().int().min(0).optional();

/** Un error esperado se explica; uno inesperado no muestra más que su código. */
async function answer(work: () => Promise<string>): Promise<CallToolResult> {
  try {
    return { content: [{ type: "text", text: await work() }] };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    const text = error instanceof FilesError ? error.message : `No se pudo completar${code ? ` (${code})` : ""}.`;
    return { isError: true, content: [{ type: "text", text }] };
  }
}

/**
 * Servidor MCP de los archivos del computador. Se agrega en Ajustes > Conectores:
 * lo que lee va marcado `readOnlyHint` y el asistente lo usa directo; el resto
 * espera la aprobación de la persona en la cola.
 */
export function createFilesServer(files: FileWorkspace): McpServer {
  const server = new McpServer({ name: "social-pilot-files", version: "1.0.0" });

  server.registerTool(
    "files_list",
    {
      description: "Lista una carpeta del computador. Sin ruta, muestra las carpetas permitidas.",
      inputSchema: z.object({ path: z.string().min(1).max(1000).optional(), offset }).strict(),
      annotations: READ,
    },
    ({ path, offset: from = 0 }) =>
      answer(async () => {
        const { entries, total } = await files.list(path, from);
        const lines = entries.map((e) => (e.type === "folder" ? `[carpeta] ${e.path}` : `${e.path} (${e.size ?? "?"} bytes, ${e.modifiedAt ?? "?"})`));
        const next = from + entries.length;
        if (next < total) lines.push(`Hay ${total} en total; sigue con offset ${next}.`);
        return lines.join("\n") || "La carpeta está vacía.";
      }),
  );

  server.registerTool(
    "files_search",
    {
      description:
        "Busca archivos por nombre (where: name) o por el texto que tienen adentro (where: content). No distingue mayúsculas ni tildes. No busca dentro de PDF, Word ni otros formatos que no son texto.",
      inputSchema: z
        .object({ query: z.string().min(1).max(200), where: z.enum(["name", "content"]).default("name"), folder: z.string().min(1).max(1000).optional() })
        .strict(),
      annotations: READ,
    },
    (input) =>
      answer(async () => {
        const { hits, partial } = await files.search(input);
        const lines = hits.map((h) => (h.line === undefined ? h.path : `${h.path}:${h.line}: ${h.text ?? ""}`));
        if (!lines.length) lines.push("Sin resultados.");
        if (partial) lines.push("La búsqueda no llegó a mirar todo: acota la carpeta o el texto.");
        return lines.join("\n");
      }),
  );

  server.registerTool(
    "file_read",
    {
      description: `Lee un archivo de texto, de a ${LIMITS.readChars} caracteres.`,
      inputSchema: z.object({ path: filePath, offset }).strict(),
      annotations: READ,
    },
    ({ path, offset: from }) =>
      answer(async () => {
        const result = await files.read(path, from);
        return result.next === undefined ? result.text || "(archivo vacío)" : `${result.text}\n\n[Sigue: ${result.total} caracteres en total; pide offset ${result.next}.]`;
      }),
  );

  server.registerTool(
    "file_create",
    {
      description: "Crea un archivo de texto nuevo. Si ya existe, falla sin pisarlo.",
      inputSchema: z.object({ path: filePath, content: z.string().max(LIMITS.writeChars) }).strict(),
      annotations: CREATE,
    },
    ({ path, content }) => answer(async () => `Creado: ${await files.create(path, content)}`),
  );

  server.registerTool(
    "file_edit",
    {
      description: "Cambia un fragmento de un archivo de texto. oldText tiene que ser exacto y aparecer una sola vez. La versión anterior queda en la papelera.",
      inputSchema: z.object({ path: filePath, oldText: z.string().min(1).max(LIMITS.writeChars), newText: z.string().max(LIMITS.writeChars) }).strict(),
      annotations: CHANGE,
    },
    ({ path, oldText, newText }) =>
      answer(async () => {
        const done = await files.edit(path, oldText, newText);
        return `Editado: ${done.path}. La versión anterior quedó en la papelera (${done.trashId}).`;
      }),
  );

  server.registerTool(
    "file_delete",
    {
      description: "Manda un archivo a la papelera de Social Pilot, de donde se puede recuperar. No borra carpetas.",
      inputSchema: z.object({ path: filePath }).strict(),
      annotations: CHANGE,
    },
    ({ path }) =>
      answer(async () => {
        const done = await files.remove(path);
        return `En la papelera: ${done.path} (${done.trashId}).`;
      }),
  );

  server.registerTool(
    "trash_list",
    { description: "Lista los archivos borrados y las versiones anteriores de los editados.", inputSchema: z.object({}).strict(), annotations: READ },
    () =>
      answer(async () => {
        const entries = await files.trash();
        return entries.map((e) => `${e.id} · ${e.reason === "delete" ? "borrado" : "versión anterior"} · ${e.at} · ${e.path}`).join("\n") || "La papelera está vacía.";
      }),
  );

  server.registerTool(
    "trash_restore",
    {
      description: "Devuelve a su lugar un archivo de la papelera, con el id y la ruta de trash_list.",
      // La ruta va en los argumentos para que quien aprueba vea qué archivo cambia, no solo un id.
      inputSchema: z.object({ id: z.string().max(40), path: filePath }).strict(),
      annotations: CHANGE,
    },
    ({ id, path }) =>
      answer(async () => {
        const done = await files.restore(id, path);
        return `Recuperado: ${done.path}.${done.trashId ? ` La versión que había quedó en la papelera (${done.trashId}).` : ""}`;
      }),
  );

  return server;
}
