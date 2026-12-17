import { wallClock } from "../planner/time.js";

/*
 * Expresiones cron de cinco campos (minuto, hora, día del mes, mes, día de la
 * semana) evaluadas en la hora de reloj de la persona. Acepta `*`, números,
 * rangos `1-5`, pasos `*\/15` o `8-18/2`, listas `1,15` y los atajos
 * `@hourly`, `@daily`, `@weekly`, `@monthly`. El domingo es 0 o 7.
 * Como en cron clásico, si se fijan el día del mes y el de la semana, alcanza
 * con que coincida uno de los dos.
 */

export class CronError extends Error {
  override name = "CronError";
}

export type CronSchedule = {
  readonly source: string;
  readonly minutes: ReadonlySet<number>;
  readonly hours: ReadonlySet<number>;
  readonly days: ReadonlySet<number>;
  readonly months: ReadonlySet<number>;
  readonly weekdays: ReadonlySet<number>;
  readonly anyDay: boolean;
  readonly anyWeekday: boolean;
};

const ALIASES: Record<string, string> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
};

const FIELDS = [
  { name: "minuto", min: 0, max: 59 },
  { name: "hora", min: 0, max: 23 },
  { name: "día del mes", min: 1, max: 31 },
  { name: "mes", min: 1, max: 12 },
  { name: "día de la semana", min: 0, max: 7 },
] as const;

export function parseCron(expression: string): CronSchedule {
  const source = expression.trim().replace(/\s+/g, " ");
  if (source.length > 100) throw new CronError("La expresión cron es demasiado larga.");
  const expanded = ALIASES[source.toLowerCase()] ?? source;
  const parts = expanded.split(" ");
  if (parts.length !== 5) throw new CronError(`"${source}" no es un cron de cinco campos (minuto hora día mes día-de-la-semana).`);
  const [minutes, hours, days, months, weekdaysRaw] = parts.map((part, i) => parseField(part, FIELDS[i]!));
  const weekdays = new Set([...weekdaysRaw!].map((d) => (d === 7 ? 0 : d)));
  return {
    source,
    minutes: minutes!,
    hours: hours!,
    days: days!,
    months: months!,
    weekdays,
    anyDay: parts[2] === "*",
    anyWeekday: parts[4] === "*",
  };
}

function parseField(text: string, field: (typeof FIELDS)[number]): Set<number> {
  const values = new Set<number>();
  for (const item of text.split(",")) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(item);
    if (!match) throw new CronError(`"${item}" no es válido en el campo ${field.name}.`);
    const [, range, stepText] = match;
    let from: number = field.min;
    let to: number = field.max;
    if (range !== "*") {
      const [a, b] = range!.split("-").map(Number);
      from = a!;
      to = b ?? (stepText ? field.max : a!);
    }
    const step = stepText ? Number(stepText) : 1;
    if (from < field.min || to > field.max || from > to) {
      throw new CronError(`El campo ${field.name} va de ${field.min} a ${field.max}: "${item}" se sale.`);
    }
    if (step < 1 || step > field.max) throw new CronError(`El paso de "${item}" no es válido.`);
    for (let v = from; v <= to; v += step) values.add(v);
  }
  return values;
}

type Wall = ReturnType<typeof wallClock>;

function dayMatches(schedule: CronSchedule, wall: Wall): boolean {
  if (!schedule.months.has(wall.month)) return false;
  const weekday = new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay();
  const dom = schedule.days.has(wall.day);
  const dow = schedule.weekdays.has(weekday);
  if (schedule.anyDay && schedule.anyWeekday) return true;
  if (schedule.anyDay) return dow;
  if (schedule.anyWeekday) return dom;
  return dom || dow;
}

/** Si el minuto de reloj que contiene `instant` cumple el cron. */
export function cronMatches(schedule: CronSchedule, instant: Date, timeZone: string): boolean {
  const wall = wallClock(instant, timeZone);
  return dayMatches(schedule, wall) && schedule.hours.has(wall.hour) && schedule.minutes.has(wall.minute);
}

const MINUTE = 60_000;
/** Más allá de esto el cron no tiene próxima vez (por ejemplo, un 31 de febrero). */
const HORIZON_MS = 366 * 86_400_000 * 5;

/**
 * Próximo minuto, estrictamente después de `after`, que cumple el cron en la
 * zona de la persona. Salta días y horas enteras que no pueden coincidir, así
 * un cron anual se resuelve en unas pocas centenas de pasos. Devuelve null si no hay.
 */
export function nextCronRun(schedule: CronSchedule, after: Date, timeZone: string): Date | null {
  let t = Math.floor(after.getTime() / MINUTE) * MINUTE + MINUTE;
  const limit = after.getTime() + HORIZON_MS;
  while (t <= limit) {
    const wall = wallClock(new Date(t), timeZone);
    if (!dayMatches(schedule, wall)) {
      t += (24 * 60 - (wall.hour * 60 + wall.minute)) * MINUTE;
      continue;
    }
    if (!schedule.hours.has(wall.hour)) {
      t += (60 - wall.minute) * MINUTE;
      continue;
    }
    if (!schedule.minutes.has(wall.minute)) {
      t += MINUTE;
      continue;
    }
    return new Date(t);
  }
  return null;
}

/**
 * Último minuto en `(since, now]` que cumple el cron, para no perder una corrida
 * si el proceso estuvo parado un rato. Recorre como mucho `since`→`now` de a un minuto.
 */
export function lastCronRunBetween(schedule: CronSchedule, since: Date, now: Date, timeZone: string): Date | null {
  const end = Math.floor(now.getTime() / MINUTE) * MINUTE;
  const start = since.getTime();
  for (let t = end; t > start; t -= MINUTE) {
    if (cronMatches(schedule, new Date(t), timeZone)) return new Date(t);
  }
  return null;
}
