// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  addPerson,
  AWAY_MS,
  Greeter,
  greetingText,
  loadGreeting,
  loadPeople,
  loadSeen,
  matchFace,
  onFacesChange,
  removePerson,
  saveGreeting,
  saveSeen,
  type Person,
} from "../src/camera/faces";

/** Rasgos falsos: todo en cero menos un valor, así la distancia entre dos es fácil de calcular. */
const face = (value: number) => Object.assign(new Float32Array(128), { 0: value });

beforeEach(() => localStorage.clear());

describe("caras registradas", () => {
  it("guarda, lista y borra, y avisa de cada cambio", () => {
    const changed = vi.fn();
    const off = onFacesChange(changed);
    const ana = addPerson("  Ana ", [face(0), face(0.1)]);
    expect(loadPeople()).toEqual([ana]);
    expect(ana.name).toBe("Ana");
    expect(changed).toHaveBeenCalledTimes(1);
    saveGreeting({ enabled: true, speak: false });
    saveSeen({ [ana.id]: 5 });

    removePerson(ana.id);
    expect(loadPeople()).toEqual([]);
    expect(localStorage.getItem("social-pilot.faces")).toBeNull();
    expect(loadSeen()).toEqual({});
    // Sin nadie registrado la cámara no queda encendida.
    expect(loadGreeting()).toEqual({ enabled: false, speak: false });
    off();
  });

  it("rechaza registros incompletos e ignora datos dañados", () => {
    expect(() => addPerson(" ", [face(0)])).toThrow();
    expect(() => addPerson("Ana", [])).toThrow();
    localStorage.setItem("social-pilot.faces", JSON.stringify([{ id: "x", name: "X", samples: [[1, 2]] }, null]));
    expect(loadPeople()).toEqual([]);
    localStorage.setItem("social-pilot.faces", "{roto");
    expect(loadPeople()).toEqual([]);
  });

  it("el saludo viene apagado", () => {
    expect(loadGreeting()).toEqual({ enabled: false, speak: true });
  });

  it("elige la más parecida y no reconoce a quien no se parece a nadie", () => {
    const ana = addPerson("Ana", [face(0)]);
    const leo = addPerson("Leo", [face(0.6)]);
    expect(matchFace(face(0.2), loadPeople())?.id).toBe(ana.id);
    expect(matchFace(face(0.45), loadPeople())?.id).toBe(leo.id);
    expect(matchFace(face(2), loadPeople())).toBeNull();
    expect(matchFace(face(0), [])).toBeNull();
  });
});

describe("Greeter", () => {
  const ana: Person = { id: "a", name: "Ana", createdAt: "", samples: [] };

  it("saluda una vez al verla dos veces seguidas, y de nuevo solo si se fue un rato", () => {
    const greeter = new Greeter();
    expect(greeter.look([ana], 0)).toEqual([]);
    expect(greeter.look([ana], 1000)).toEqual([ana]);
    expect(greeter.look([ana], 2000)).toEqual([]);
    // Sigue frente a la pantalla más de media hora: no se fue, no se la saluda de nuevo.
    for (let t = 0; t <= 2 * AWAY_MS; t += AWAY_MS / 3) expect(greeter.look([ana], 2000 + t)).toEqual([]);

    const back = 2000 + 3 * AWAY_MS + 1;
    greeter.look([], back - 10);
    expect(greeter.look([ana], back)).toEqual([]);
    expect(greeter.look([ana], back + 1000)).toEqual([ana]);
  });

  it("un reconocimiento suelto no alcanza", () => {
    const greeter = new Greeter();
    greeter.look([ana], 0);
    greeter.look([], 1000);
    expect(greeter.look([ana], 2000)).toEqual([]);
    // La misma persona dos veces en una mirada cuenta una sola.
    expect(new Greeter().look([ana, ana], 0)).toEqual([]);
  });

  it("saluda según la hora", () => {
    const at = (h: number) => greetingText("Ana", new Date(2026, 0, 1, h));
    expect([at(8), at(15), at(22), at(3)]).toEqual(["Buenos días, Ana", "Buenas tardes, Ana", "Buenas noches, Ana", "Buenos días, Ana"]);
  });
});
