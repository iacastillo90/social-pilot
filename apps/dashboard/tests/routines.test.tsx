// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api, type Routine, type RoutineRun } from "../src/api";
import { describeCron, noticeView } from "../src/routines";
import { RoutinesTab } from "../src/RoutinesTab";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const lastRun: RoutineRun = {
  id: "run-1",
  kind: "routine",
  routineId: "resumen",
  title: "Resumen de la mañana",
  trigger: "schedule",
  status: "done",
  startedAt: "2026-12-17T11:00:00.000Z",
  finishedAt: "2026-12-17T11:00:20.000Z",
  output: "Hoy tenés 2 tareas y una reunión a las 10.",
  conversationId: "run-1",
};

const routine = (overrides: Partial<Routine> = {}): Routine => ({
  id: "resumen",
  name: "Resumen de la mañana",
  schedule: "0 8 * * 1-5",
  prompt: "Resumime el día.",
  enabled: true,
  allowWrites: false,
  notify: true,
  nextRunAt: "2026-12-18T11:00:00.000Z",
  lastRun,
  running: false,
  yaml: 'id: resumen\nname: Resumen de la mañana\nschedule: "0 8 * * 1-5"\nprompt: Resumime el día.\n',
  ...overrides,
});

function mockApi(list: Routine[] = [routine()]) {
  vi.spyOn(api.routines, "list").mockResolvedValue({ routines: list, errors: [{ file: "rota.yaml", error: "falta schedule" }], template: "id: nueva\n" });
  vi.spyOn(api.routines, "runs").mockResolvedValue([lastRun]);
  vi.spyOn(api.proactivity, "get").mockResolvedValue({ quietHours: { start: "22:00", end: "08:00" }, review: { enabled: true, everyMinutes: 30, lookaheadMinutes: 60 } });
}

describe("rutinas: textos", () => {
  it("describe los cron comunes en palabras y deja los raros tal cual", () => {
    expect(describeCron("0 8 * * 1-5")).toBe("De lunes a viernes a las 08:00");
    expect(describeCron("30 7 * * *")).toBe("Todos los días a las 07:30");
    expect(describeCron("0 9 * * 6,0")).toBe("Sábados y domingos a las 09:00");
    expect(describeCron("0 18 * * 1,3")).toBe("Los lunes y miércoles a las 18:00");
    expect(describeCron("0 9,18 * * *")).toBe("Todos los días a las 09:00 y 18:00");
    expect(describeCron("0 10 1 * *")).toBe("El día 1 de cada mes a las 10:00");
    expect(describeCron("*/15 * * * *")).toBe("Cada 15 minutos");
    expect(describeCron("0 7 * * 7")).toBe("Los domingos a las 07:00");
    expect(describeCron("@daily")).toBe("Todos los días a las 00:00");
    expect(describeCron("0 8 * 1 *")).toBe("Cron: 0 8 * 1 *");
    expect(describeCron("5 */2 * * *")).toBe("Cron: 5 */2 * * *");
  });

  it("lleva los avisos de rutina a su pestaña y deja los demás como estaban", () => {
    expect(noticeView({ kind: "routine", title: "Resumen: listo" })).toEqual({ heading: "Rutina", text: "Resumen: listo", href: "#/organizador/rutinas" });
    expect(noticeView({ kind: "reminder", title: "Llamar" }).text).toBe("Recordatorio: Llamar");
    expect(noticeView({ kind: "system", title: "Revisá la conexión" }).href).toBeUndefined();
  });
});

describe("Organizador > Rutinas", () => {
  it("muestra la rutina, su próxima corrida, el último resultado y los archivos rotos", async () => {
    mockApi();
    render(<RoutinesTab toast={vi.fn()} />);
    expect(await screen.findByText("De lunes a viernes a las 08:00", { exact: false })).toBeTruthy();
    expect(screen.getByText(/rota\.yaml/)).toBeTruthy();
    expect(screen.getAllByText("Hoy tenés 2 tareas y una reunión a las 10.").length).toBeGreaterThan(0);
    expect(screen.getByText(/solo lee/)).toBeTruthy();
    expect(await screen.findByLabelText("Cuándo puede avisarte")).toBeTruthy();
  });

  it("corre una rutina a mano y la apaga", async () => {
    mockApi();
    const runNow = vi.spyOn(api.routines, "run").mockResolvedValue({ ...lastRun, trigger: "manual", status: "running" });
    const setEnabled = vi.spyOn(api.routines, "setEnabled").mockResolvedValue(routine({ enabled: false }));
    const toast = vi.fn();
    render(<RoutinesTab toast={toast} />);
    fireEvent.click(await screen.findByRole("button", { name: "Correr ahora" }));
    await waitFor(() => expect(runNow).toHaveBeenCalledWith("resumen"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Apagar" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Apagar" }));
    await waitFor(() => expect(setEnabled).toHaveBeenCalledWith("resumen", false));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Rutina apagada"));
  });

  it("crea una rutina desde la plantilla y no cierra el editor si el servidor la rechaza", async () => {
    mockApi([]);
    const create = vi.spyOn(api.routines, "create").mockRejectedValueOnce(new Error("schedule no es un cron válido"));
    const toast = vi.fn();
    render(<RoutinesTab toast={toast} />);
    fireEvent.click(await screen.findByRole("button", { name: "Nueva rutina" }));
    const editor = screen.getByLabelText("Nueva rutina (YAML)") as HTMLTextAreaElement;
    expect(editor.value).toBe("id: nueva\n");
    fireEvent.change(editor, { target: { value: "id: mala\n" } });
    fireEvent.click(screen.getByRole("button", { name: "Crear rutina" }));
    await waitFor(() => expect(create).toHaveBeenCalledWith("id: mala\n"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("schedule no es un cron válido", { tone: "error" }));
    expect(screen.getByLabelText("Nueva rutina (YAML)")).toBeTruthy();
  });

  it("guarda las horas de silencio", async () => {
    mockApi([]);
    const set = vi.spyOn(api.proactivity, "set").mockImplementation((s) => Promise.resolve(s));
    render(<RoutinesTab toast={vi.fn()} />);
    const quiet = await screen.findByLabelText("No avisar de noche");
    fireEvent.click(quiet);
    const form = screen.getByLabelText("Cuándo puede avisarte");
    fireEvent.submit(form);
    await waitFor(() => expect(set).toHaveBeenCalledWith(expect.objectContaining({ quietHours: null })));
  });
});
