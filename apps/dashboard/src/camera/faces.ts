/*
 * Caras registradas y a quién saludar. Todo vive en este navegador
 * (localStorage): ni las fotos ni los rasgos se mandan a la API ni al modelo.
 * Reconocer sirve solo para saludar: nunca aprueba, entra ni abre nada.
 */

const FACES_KEY = "social-pilot.faces";
const GREETING_KEY = "social-pilot.face-greeting";
const SEEN_KEY = "social-pilot.faces-seen";
const CHANGE_EVENT = "social-pilot:faces";

/** Cuántas muestras se guardan de cada cara. */
export const FACE_SAMPLES = 5;
const DESCRIPTOR_LENGTH = 128;
/**
 * Distancia máxima para decir que dos caras son la misma. El modelo recomienda
 * 0,6; aquí es más estricta porque saludar mal es peor que no saludar.
 */
export const MATCH_DISTANCE = 0.5;
/** Hay que verla en dos miradas seguidas: una sola puede ser un error. */
export const SIGHTINGS_TO_GREET = 2;
/** Vuelve a saludar cuando estuvo este rato sin aparecer. */
export const AWAY_MS = 30 * 60_000;

export type Person = { id: string; name: string; createdAt: string; samples: number[][] };
export type GreetingSettings = { enabled: boolean; speak: boolean };
export type Descriptor = ArrayLike<number>;

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") as unknown;
  } catch {
    return null;
  }
}

function isPerson(value: unknown): value is Person {
  const person = value as Person | null;
  return (
    typeof person?.id === "string" &&
    typeof person.name === "string" &&
    Array.isArray(person.samples) &&
    person.samples.length > 0 &&
    person.samples.every((s) => Array.isArray(s) && s.length === DESCRIPTOR_LENGTH && s.every(Number.isFinite))
  );
}

export function loadPeople(): Person[] {
  const stored = read(FACES_KEY);
  return Array.isArray(stored) ? stored.filter(isPerson) : [];
}

function savePeople(people: Person[]): void {
  try {
    if (people.length) localStorage.setItem(FACES_KEY, JSON.stringify(people));
    else localStorage.removeItem(FACES_KEY);
  } catch {
    throw new Error("Este navegador no dejó guardar la cara.");
  }
  notify();
}

export function addPerson(name: string, samples: readonly Descriptor[], now = new Date()): Person {
  const person: Person = {
    id: crypto.randomUUID(),
    name: name.trim(),
    createdAt: now.toISOString(),
    samples: samples.map((sample) => Array.from(sample, (n) => Math.round(n * 1e4) / 1e4)),
  };
  if (!person.name || !isPerson(person)) throw new Error("Faltan el nombre o las muestras de la cara.");
  savePeople([...loadPeople(), person]);
  return person;
}

export function removePerson(id: string): void {
  const people = loadPeople().filter((person) => person.id !== id);
  savePeople(people);
  const { [id]: _removed, ...seen } = loadSeen();
  saveSeen(seen);
  // Sin caras no hay a quién saludar: la cámara no tiene por qué seguir prendida.
  if (!people.length) saveGreeting({ ...loadGreeting(), enabled: false });
}

export function loadGreeting(): GreetingSettings {
  const stored = read(GREETING_KEY) as Partial<GreetingSettings> | null;
  return { enabled: stored?.enabled === true, speak: stored?.speak !== false };
}

export function saveGreeting(settings: GreetingSettings): void {
  try {
    localStorage.setItem(GREETING_KEY, JSON.stringify(settings));
  } catch {
    throw new Error("Este navegador no dejó guardar el ajuste.");
  }
  notify();
}

/** Encender o apagar el saludo hablando: el mismo ajuste que la casilla de Ajustes. */
export function setGreetingByVoice(on: boolean): void {
  if (on && !loadPeople().length) throw new Error("Primero registra tu cara en Ajustes, en la pestaña Cámara.");
  saveGreeting({ ...loadGreeting(), enabled: on });
}

function notify(): void {
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Avisa cuando cambian las caras o el ajuste, también desde otra pestaña. */
export function onFacesChange(listener: () => void): () => void {
  const onStorage = (event: StorageEvent): void => {
    if (event.key === null || event.key === FACES_KEY || event.key === GREETING_KEY) listener();
  };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}

type Seen = Record<string, number>;

export function loadSeen(): Seen {
  const stored = read(SEEN_KEY);
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, number] => typeof entry[1] === "number"));
}

export function saveSeen(seen: Seen): void {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch {
    /* almacenamiento no disponible: a lo sumo saluda de más */
  }
}

export function faceDistance(a: Descriptor, b: Descriptor): number {
  let sum = 0;
  for (let i = 0; i < DESCRIPTOR_LENGTH; i += 1) sum += ((a[i] ?? 0) - (b[i] ?? 0)) ** 2;
  return Math.sqrt(sum);
}

/** La persona registrada más parecida, o null si ninguna se parece lo suficiente. */
export function matchFace(face: Descriptor, people: readonly Person[]): Person | null {
  let best: Person | null = null;
  let distance = MATCH_DISTANCE;
  for (const person of people) {
    for (const sample of person.samples) {
      const d = faceDistance(face, sample);
      if (d < distance) {
        best = person;
        distance = d;
      }
    }
  }
  return best;
}

/** Decide a quién saludar en cada mirada. Sin reloj ni almacenamiento propios, para poder probarlo. */
export class Greeter {
  private streak = new Map<string, number>();

  constructor(readonly seen: Seen = {}) {}

  look(present: readonly Person[], now: number): Person[] {
    const streak = new Map<string, number>();
    const greet: Person[] = [];
    for (const person of present) {
      if (streak.has(person.id)) continue;
      const count = (this.streak.get(person.id) ?? 0) + 1;
      streak.set(person.id, count);
      if (count < SIGHTINGS_TO_GREET) continue;
      const last = this.seen[person.id];
      if (last === undefined || now - last >= AWAY_MS) greet.push(person);
      this.seen[person.id] = now;
    }
    this.streak = streak;
    return greet;
  }
}

/** Con las mismas horas que el saludo de Hoy (`hoy/common.ts`). */
export function greetingText(name: string, now = new Date()): string {
  const hour = now.getHours();
  const hello = hour < 12 ? "Buenos días" : hour < 20 ? "Buenas tardes" : "Buenas noches";
  return `${hello}, ${name}`;
}
