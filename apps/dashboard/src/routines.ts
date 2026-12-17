import type { PlannerNotification, RoutineRun } from "./api";

/* Textos de Organizador > Rutinas, separados para probarlos sin el DOM. */

const DAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

function plural(day: string): string {
  return day.endsWith("s") ? day : `${day}s`;
}

function list(items: string[]): string {
  return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} y ${items.at(-1)}`;
}

/** Valores de un campo cron simple (números y rangos sin paso), o null si es más complejo. En el día de la semana, 7 es domingo (0). */
function values(field: string, max: number, weekday = false): number[] | null {
  const out: number[] = [];
  for (const part of field.split(",")) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!match) return null;
    const from = Number(match[1]);
    const to = match[2] ? Number(match[2]) : from;
    if (to > max || from > to) return null;
    for (let v = from; v <= to; v += 1) out.push(weekday && v === 7 ? 0 : v);
  }
  return [...new Set(out)];
}

/**
 * Un cron en palabras para los casos comunes ("De lunes a viernes a las 08:00").
 * Lo que no reconoce lo muestra tal cual, así nunca dice algo falso.
 */
export function describeCron(expression: string): string {
  const source = expression.trim().replace(/\s+/g, " ");
  const alias: Record<string, string> = { "@hourly": "Cada hora", "@daily": "Todos los días a las 00:00", "@weekly": "Los domingos a las 00:00", "@monthly": "El día 1 de cada mes a las 00:00" };
  if (alias[source]) return alias[source];
  const parts = source.split(" ");
  if (parts.length !== 5) return `Cron: ${source}`;
  const [minute, hour, day, month, weekday] = parts as [string, string, string, string, string];

  const every = /^\*\/(\d+)$/.exec(minute);
  if (every && hour === "*" && day === "*" && month === "*" && weekday === "*") return `Cada ${every[1]} minutos`;
  if (minute === "0" && hour === "*" && day === "*" && month === "*" && weekday === "*") return "Cada hora";

  const minutes = values(minute, 59);
  const hours = values(hour, 23);
  if (!minutes || !hours || minutes.length !== 1 || month !== "*") return `Cron: ${source}`;
  const at = hours.map((h) => `${String(h).padStart(2, "0")}:${String(minutes[0]).padStart(2, "0")}`);
  const time = at.length === 1 ? `a las ${at[0]}` : `a las ${list(at)}`;

  if (day === "*" && weekday === "*") return `Todos los días ${time}`;
  if (weekday === "*") {
    const days = values(day, 31);
    return days ? `${days.length === 1 ? "El día" : "Los días"} ${list(days.map(String))} de cada mes ${time}` : `Cron: ${source}`;
  }
  if (day !== "*") return `Cron: ${source}`;
  const weekdays = values(weekday, 7, true)?.sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  if (!weekdays) return `Cron: ${source}`;
  const key = weekdays.join(",");
  if (key === "1,2,3,4,5") return `De lunes a viernes ${time}`;
  if (key === "6,0") return `Sábados y domingos ${time}`;
  if (weekdays.length === 7) return `Todos los días ${time}`;
  const names = weekdays.map((d) => plural(DAYS[d]!));
  return `Los ${list(names)} ${time}`;
}

export const RUN_STATUS_LABEL: Record<RoutineRun["status"], string> = { running: "Corriendo", done: "Lista", failed: "Falló" };
export const RUN_STATUS_TONE = { running: "live", done: "ok", failed: "bad" } as const;
export const RUN_TRIGGER_LABEL: Record<RoutineRun["trigger"], string> = {
  schedule: "a su hora",
  manual: "a mano",
  assistant: "pedida al asistente",
};

/** Cómo se muestra un aviso: título del toast, texto y a dónde lleva. */
export function noticeView(n: Pick<PlannerNotification, "kind" | "title">): { heading: string; text: string; href?: string } {
  if (n.kind === "routine") return { heading: "Rutina", text: n.title, href: "#/organizador/rutinas" };
  if (n.kind === "system") return { heading: "Aviso", text: n.title };
  return { heading: "Recordatorio", text: `Recordatorio: ${n.title}` };
}

/** Opciones de los selectores de la revisión periódica, en minutos. */
export const REVIEW_EVERY = [15, 30, 60, 120, 240];
export const REVIEW_LOOKAHEAD = [15, 30, 60, 120];
