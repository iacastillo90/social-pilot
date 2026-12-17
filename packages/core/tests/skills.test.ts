import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BUILTIN_SKILLS, createSkillStore, parseSkillMarkdown, SKILL_TEMPLATE, SkillInputError, SkillNotFoundError } from "@social-pilot/core";

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "skills-test-"));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const skill = (name: string, description = "Para pedidos de prueba sobre algo puntual.", body = "1. Hacé esto.\n2. Después aquello.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;

describe("parseSkillMarkdown", () => {
  it("lee el encabezado y el cuerpo, también con CRLF y BOM", () => {
    const parsed = parseSkillMarkdown(`\uFEFF${skill("viajes").replace(/\n/g, "\r\n")}`);
    expect(parsed).toMatchObject({ name: "viajes", description: "Para pedidos de prueba sobre algo puntual.", body: "1. Hacé esto.\n2. Después aquello." });
  });

  it("las incluidas y la plantilla son válidas", () => {
    expect(BUILTIN_SKILLS.map((s) => parseSkillMarkdown(s).name)).toEqual(["post-linkedin", "resumen-del-dia", "planificar-semana"]);
    expect(parseSkillMarkdown(SKILL_TEMPLATE).name).toBe("mi-habilidad");
  });

  it.each([
    ["sin encabezado", "# Hola\nnada"],
    ["sin cuerpo", "---\nname: vacia\ndescription: Para nada en particular, de prueba.\n---\n"],
    ["nombre inválido", skill("Con Espacios")],
    ["descripción corta", skill("corta", "corta")],
    ["campo de más", "---\nname: extra\ndescription: Para pedidos de prueba sobre algo.\ntools: [x]\n---\nCuerpo"],
    ["YAML roto", "---\nname: [\n---\nCuerpo"],
    ["clave repetida", "---\nname: a1\nname: a2\ndescription: Para pedidos de prueba sobre algo.\n---\nCuerpo"],
    ["cuerpo enorme", skill("larga", undefined, "x".repeat(12_001))],
  ])("rechaza %s", (_label, markdown) => {
    expect(() => parseSkillMarkdown(markdown)).toThrow(SkillInputError);
  });
});

describe("SkillStore", () => {
  it("lista las incluidas encendidas y suma las propias", async () => {
    const store = createSkillStore({ storageDir: dir });
    expect((await store.enabled()).map((s) => s.name)).toEqual(["planificar-semana", "post-linkedin", "resumen-del-dia"]);

    const created = await store.create(skill("viajes"));
    expect(created).toMatchObject({ name: "viajes", source: "custom", enabled: true, overridesBuiltin: false });
    expect((await store.read("viajes")).body).toContain("Hacé esto");
    await expect(store.create(skill("viajes"))).rejects.toThrow(/Ya hay/);
  });

  it("una propia reemplaza a la incluida y al borrarla vuelve la incluida", async () => {
    const store = createSkillStore({ storageDir: dir });
    await expect(store.create(skill("post-linkedin"))).rejects.toThrow(/incluida/);
    const replaced = await store.replace("post-linkedin", skill("post-linkedin", "Mi versión para posts de LinkedIn cortos.", "Tres líneas y listo."));
    expect(replaced).toMatchObject({ source: "custom", overridesBuiltin: true });
    expect((await store.read("post-linkedin")).body).toBe("Tres líneas y listo.");

    await store.remove("post-linkedin");
    const back = (await store.list()).skills.find((s) => s.name === "post-linkedin");
    expect(back?.source).toBe("builtin");
    await expect(store.remove("post-linkedin")).rejects.toThrow(/se pueden apagar/);
  });

  it("apagar una la saca de la lista del modelo y no se puede leer", async () => {
    const store = createSkillStore({ storageDir: dir });
    await store.setEnabled("resumen-del-dia", false);
    expect((await store.enabled()).map((s) => s.name)).not.toContain("resumen-del-dia");
    await expect(store.read("resumen-del-dia")).rejects.toThrow(SkillNotFoundError);
    await store.setEnabled("resumen-del-dia", true);
    expect((await store.read("resumen-del-dia")).name).toBe("resumen-del-dia");
    await expect(store.setEnabled("no-existe", false)).rejects.toThrow(SkillNotFoundError);
  });

  it("el nombre no cambia al editar y una inexistente es 404", async () => {
    const store = createSkillStore({ storageDir: dir });
    await store.create(skill("viajes"));
    await expect(store.replace("viajes", skill("otra"))).rejects.toThrow(/no se cambia/);
    await expect(store.replace("nada", skill("nada"))).rejects.toThrow(SkillNotFoundError);
    await expect(store.remove("nada")).rejects.toThrow(SkillNotFoundError);
    await expect(store.remove("../x")).rejects.toThrow(SkillNotFoundError);
  });

  it("informa los archivos rotos sin romper el resto", async () => {
    const skillsDir = path.join(dir, "assistant", "skills");
    await fs.mkdir(skillsDir, { recursive: true });
    await fs.writeFile(path.join(skillsDir, "rota.md"), "sin encabezado");
    await fs.writeFile(path.join(skillsDir, "cambiada.md"), skill("otro-nombre"));
    const { skills, errors } = await createSkillStore({ storageDir: dir }).list();
    expect(skills).toHaveLength(3);
    expect(errors.map((e) => e.file).sort()).toEqual(["cambiada.md", "rota.md"]);
    expect(errors.find((e) => e.file === "cambiada.md")?.error).toMatch(/no coincide/);
  });
});
