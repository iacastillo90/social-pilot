// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api, type Skill, type SkillsState } from "../src/api";
import { SkillsTab } from "../src/settings/Skills";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const md = (name: string) => `---\nname: ${name}\ndescription: Para algo.\n---\nPasos.\n`;
const skill = (overrides: Partial<Skill>): Skill => ({
  name: "post-linkedin",
  description: "Para escribir una publicación de LinkedIn.",
  markdown: md("post-linkedin"),
  source: "builtin",
  enabled: true,
  overridesBuiltin: false,
  ...overrides,
});
const state = (skills: Skill[], errors: SkillsState["errors"] = []): SkillsState => ({ skills, errors, template: md("mi-habilidad") });

describe("Ajustes > Habilidades", () => {
  it("muestra incluidas y propias, y no deja borrar una incluida", async () => {
    vi.spyOn(api.skills, "list").mockResolvedValue(
      state([skill({}), skill({ name: "viajes", description: "Para viajes.", source: "custom", enabled: false })], [{ file: "rota.md", error: "Falta el encabezado" }]),
    );
    render(<SkillsTab toast={vi.fn()} />);
    expect(await screen.findByText("post-linkedin")).toBeTruthy();
    expect(screen.getByText("Incluida")).toBeTruthy();
    expect(screen.getByText("Propia")).toBeTruthy();
    expect(screen.getByText("1 encendidas")).toBeTruthy();
    expect(screen.getByText(/rota\.md no se pudo leer/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Borrar" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Copiar y editar" })).toBeTruthy();
  });

  it("apaga una y crea otra desde la plantilla", async () => {
    vi.spyOn(api.skills, "list").mockResolvedValue(state([skill({})]));
    const setEnabled = vi.spyOn(api.skills, "setEnabled").mockResolvedValue(skill({ enabled: false }));
    const create = vi.spyOn(api.skills, "create").mockResolvedValue(skill({ name: "viajes", source: "custom" }));
    const toast = vi.fn();
    render(<SkillsTab toast={toast} />);

    fireEvent.click(await screen.findByRole("button", { name: "Apagar" }));
    await waitFor(() => expect(setEnabled).toHaveBeenCalledWith("post-linkedin", false));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Habilidad apagada"));

    fireEvent.click(screen.getByRole("button", { name: "Nueva habilidad" }));
    const editor = screen.getByLabelText("Nueva habilidad (Markdown)") as HTMLTextAreaElement;
    expect(editor.value).toContain("mi-habilidad");
    fireEvent.change(editor, { target: { value: md("viajes") } });
    fireEvent.click(screen.getByRole("button", { name: "Crear habilidad" }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(md("viajes")));
    await waitFor(() => expect(screen.queryByLabelText("Nueva habilidad (Markdown)")).toBeNull());
  });

  it("deja el editor abierto si el servidor rechaza el texto", async () => {
    vi.spyOn(api.skills, "list").mockResolvedValue(state([skill({})]));
    const update = vi.spyOn(api.skills, "update").mockRejectedValue(new Error("Falta el encabezado"));
    const toast = vi.fn();
    render(<SkillsTab toast={toast} />);
    fireEvent.click(await screen.findByRole("button", { name: "Copiar y editar" }));
    fireEvent.click(screen.getByRole("button", { name: "Guardar habilidad" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("post-linkedin", md("post-linkedin")));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Falta el encabezado"));
    expect(screen.getByLabelText("Habilidad (Markdown)")).toBeTruthy();
  });
});
