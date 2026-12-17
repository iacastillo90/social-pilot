import fs from "node:fs/promises";
import path from "node:path";

import { parse as parseYaml, YAMLParseError } from "yaml";
import { z } from "zod";

import { loadConfig } from "../config/index.js";
import { readJsonFile, withFileLock, writeJsonFile, writeTextFile } from "../storage/index.js";
import { BUILTIN_SKILLS } from "./builtin.js";

export { BUILTIN_SKILLS };

/*
 * Habilidades (idea de OpenClaw y del formato SKILL.md): instrucciones en
 * Markdown para un tipo de tarea, con un encabezado YAML que dice cómo se
 * llaman y cuándo sirven. El asistente ve solo la lista (nombre y
 * descripción) y lee el cuerpo con `skill_read` cuando el pedido encaja, así
 * el prompt no crece con cada habilidad.
 *
 * Son texto, no permisos: no suman herramientas ni saltean la política. Solo
 * se crean desde el panel; el asistente no tiene cómo escribirlas, para que una
 * página con instrucciones escondidas no pueda dejar una orden guardada.
 */

export const SKILL_NAME_PATTERN = /^[a-z][a-z0-9-]{1,39}$/;
export const MAX_SKILLS = 40;
export const SKILL_MAX_BYTES = 16_000;
export const SKILL_BODY_MAX_CHARS = 12_000;
export const SKILL_DESCRIPTION_MAX_CHARS = 300;

export class SkillInputError extends Error {
  override name = "SkillInputError";
}

export class SkillNotFoundError extends Error {
  override name = "SkillNotFoundError";
  constructor(readonly skill: string) {
    super(`No existe la habilidad ${skill}.`);
  }
}

const frontmatterSchema = z
  .object({
    name: z.string().regex(SKILL_NAME_PATTERN, "name va en minúsculas, con letras, números y guiones (2 a 40)."),
    description: z.string().trim().min(10, "description dice cuándo usarla, en una frase.").max(SKILL_DESCRIPTION_MAX_CHARS),
  })
  .strict();

export type Skill = {
  name: string;
  description: string;
  body: string;
  /** El archivo tal cual, para editarlo. */
  markdown: string;
};

export type SkillView = Omit<Skill, "body"> & {
  source: "builtin" | "custom";
  enabled: boolean;
  /** Una propia que reemplaza a la incluida del mismo nombre. */
  overridesBuiltin: boolean;
};

/** Lo que ve el modelo en el prompt. */
export type SkillSummary = { name: string; description: string };

/** Lee una habilidad: encabezado `---` con name y description, y el cuerpo en Markdown. */
export function parseSkillMarkdown(markdown: string): Skill {
  if (Buffer.byteLength(markdown, "utf-8") > SKILL_MAX_BYTES) throw new SkillInputError(`La habilidad pasa de ${SKILL_MAX_BYTES / 1000} KB.`);
  const text = markdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!match) throw new SkillInputError("Falta el encabezado: empezá con --- y una línea name y otra description, y cerralo con ---.");
  let data: unknown;
  try {
    data = parseYaml(match[1]!, { schema: "core", maxAliasCount: 0, uniqueKeys: true, logLevel: "error" });
  } catch (error) {
    const message = error instanceof YAMLParseError ? error.message.split("\n")[0] : "no se pudo leer";
    throw new SkillInputError(`El encabezado no es YAML válido: ${message}`);
  }
  const parsed = frontmatterSchema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new SkillInputError(`${issue.path.length ? `${issue.path.join(".")}: ` : ""}${issue.message}`);
  }
  const body = match[2]!.trim();
  if (!body) throw new SkillInputError("La habilidad no tiene instrucciones debajo del encabezado.");
  if (body.length > SKILL_BODY_MAX_CHARS) throw new SkillInputError(`Las instrucciones pasan de ${SKILL_BODY_MAX_CHARS} caracteres.`);
  return { name: parsed.data.name, description: parsed.data.description.replace(/\s+/g, " "), body, markdown: `${text.trim()}\n` };
}

/** Plantilla para una habilidad nueva (la ofrece el dashboard). */
export const SKILL_TEMPLATE = `---
name: mi-habilidad
description: Para qué pedidos sirve, en una frase (el asistente la elige por esto).
---
# Mi habilidad

1. Qué consultar primero y con qué herramienta.
2. Cómo armar la respuesta: orden, largo, tono.
3. Qué no hacer nunca.
`;

const BUILTINS: Skill[] = BUILTIN_SKILLS.map(parseSkillMarkdown);

type SkillSettings = { disabled: string[] };

/**
 * Habilidades incluidas más las propias, en
 * `<storage>/assistant/skills/<name>.md`. Una propia con el nombre de una
 * incluida la reemplaza; apagar una la saca de la lista del modelo.
 */
export class SkillStore {
  private readonly dir: string;
  private readonly settingsPath: string;
  private readonly lockPath: string;

  constructor(storageDir: string) {
    this.dir = path.join(storageDir, "assistant", "skills");
    this.settingsPath = path.join(storageDir, "assistant", "skills-settings.json");
    this.lockPath = path.join(storageDir, "assistant", "skills.lock");
  }

  /** Todas, con su origen y estado, y los archivos que no se pudieron leer. */
  async list(): Promise<{ skills: SkillView[]; errors: { file: string; error: string }[] }> {
    const [{ skills: custom, errors }, settings] = await Promise.all([this.loadCustom(), this.settings()]);
    const disabled = new Set(settings.disabled);
    const byName = new Map(custom.map((s) => [s.name, s]));
    const views: SkillView[] = BUILTINS.filter((b) => !byName.has(b.name)).map((b) => this.view(b, "builtin", disabled, false));
    for (const skill of custom) views.push(this.view(skill, "custom", disabled, BUILTINS.some((b) => b.name === skill.name)));
    views.sort((a, b) => a.name.localeCompare(b.name));
    return { skills: views, errors };
  }

  /** Las encendidas, para el prompt. */
  async enabled(): Promise<SkillSummary[]> {
    const { skills } = await this.list();
    return skills.filter((s) => s.enabled).map(({ name, description }) => ({ name, description }));
  }

  /** El cuerpo de una habilidad encendida. */
  async read(name: string): Promise<Skill> {
    const { skills } = await this.list();
    const view = skills.find((s) => s.name === name && s.enabled);
    if (!view) throw new SkillNotFoundError(name);
    return parseSkillMarkdown(view.markdown);
  }

  async create(markdown: string): Promise<SkillView> {
    const skill = parseSkillMarkdown(markdown);
    return this.write(skill, "create");
  }

  /** Reemplaza una propia, o crea la propia que reemplaza a una incluida. El nombre no cambia. */
  async replace(name: string, markdown: string): Promise<SkillView> {
    const skill = parseSkillMarkdown(markdown);
    if (skill.name !== name) throw new SkillInputError("El nombre de una habilidad no se cambia: creá una nueva y borrá esta.");
    return this.write(skill, "replace");
  }

  async setEnabled(name: string, enabled: boolean): Promise<SkillView> {
    const { skills } = await this.list();
    if (!skills.some((s) => s.name === name)) throw new SkillNotFoundError(name);
    await withFileLock(this.lockPath, async () => {
      const settings = await this.settings();
      const disabled = new Set(settings.disabled);
      if (enabled) disabled.delete(name);
      else disabled.add(name);
      await writeJsonFile(this.settingsPath, { disabled: [...disabled].sort() });
    });
    return (await this.list()).skills.find((s) => s.name === name)!;
  }

  /** Borra una propia. Si reemplazaba a una incluida, vuelve la incluida. */
  async remove(name: string): Promise<void> {
    if (!SKILL_NAME_PATTERN.test(name)) throw new SkillNotFoundError(name);
    await withFileLock(this.lockPath, async () => {
      try {
        await fs.unlink(this.file(name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        if (BUILTINS.some((b) => b.name === name)) throw new SkillInputError("Las habilidades incluidas no se borran: se pueden apagar.");
        throw new SkillNotFoundError(name);
      }
    });
  }

  private view(skill: Skill, source: SkillView["source"], disabled: Set<string>, overridesBuiltin: boolean): SkillView {
    const { body: _body, ...rest } = skill;
    return { ...rest, source, enabled: !disabled.has(skill.name), overridesBuiltin };
  }

  private async write(skill: Skill, mode: "create" | "replace"): Promise<SkillView> {
    const builtin = BUILTINS.some((b) => b.name === skill.name);
    await withFileLock(this.lockPath, async () => {
      const files = await this.files();
      const exists = files.includes(`${skill.name}.md`);
      if (mode === "create" && exists) throw new SkillInputError(`Ya hay una habilidad propia llamada ${skill.name}.`);
      if (mode === "create" && builtin) throw new SkillInputError(`${skill.name} es una habilidad incluida: editala para reemplazarla.`);
      if (mode === "replace" && !exists && !builtin) throw new SkillNotFoundError(skill.name);
      if (!exists && files.length >= MAX_SKILLS) throw new SkillInputError(`Se pueden tener hasta ${MAX_SKILLS} habilidades propias.`);
      await writeTextFile(this.file(skill.name), skill.markdown);
    });
    return (await this.list()).skills.find((s) => s.name === skill.name)!;
  }

  private async loadCustom(): Promise<{ skills: Skill[]; errors: { file: string; error: string }[] }> {
    const skills: Skill[] = [];
    const errors: { file: string; error: string }[] = [];
    for (const file of (await this.files()).sort()) {
      try {
        const skill = parseSkillMarkdown(await fs.readFile(path.join(this.dir, file), "utf-8"));
        if (`${skill.name}.md` !== file) throw new SkillInputError(`el nombre "${skill.name}" no coincide con el del archivo.`);
        skills.push(skill);
      } catch (error) {
        errors.push({ file, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return { skills, errors };
  }

  private async files(): Promise<string[]> {
    try {
      return (await fs.readdir(this.dir)).filter((f) => f.endsWith(".md"));
    } catch {
      return [];
    }
  }

  private async settings(): Promise<SkillSettings> {
    const settings = await readJsonFile<SkillSettings>(this.settingsPath, { disabled: [] });
    return { disabled: Array.isArray(settings.disabled) ? settings.disabled.filter((s) => typeof s === "string") : [] };
  }

  private file(name: string): string {
    if (!SKILL_NAME_PATTERN.test(name)) throw new SkillInputError("Nombre de habilidad inválido.");
    return path.join(this.dir, `${name}.md`);
  }
}

export function createSkillStore(options: { storageDir?: string } = {}): SkillStore {
  return new SkillStore(options.storageDir ?? loadConfig().storageDir);
}
