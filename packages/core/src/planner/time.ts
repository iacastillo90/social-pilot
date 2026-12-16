/* Fechas en la zona horaria de la persona, sin dependencias. */

type Wall = { year: number; month: number; day: number; hour: number; minute: number; second: number };

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Hora de reloj en `timeZone` para un instante. */
export function wallClock(instant: Date, timeZone: string): Wall {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(instant).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

/** Diferencia (ms) entre la hora de reloj en `timeZone` y UTC en ese instante. */
function offsetAt(instant: number, timeZone: string): number {
  const w = wallClock(new Date(instant), timeZone);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(instant / 1000) * 1000;
}

/**
 * Instante de una hora de reloj en `timeZone`. Si esa hora se repite (fin del
 * horario de verano) devuelve la primera; si no existe (inicio), la corre una hora.
 */
export function fromWallClock(wall: Omit<Wall, "second"> & { second?: number }, timeZone: string): Date {
  const guess = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second ?? 0);
  const day = 86_400_000;
  const candidates = [guess - offsetAt(guess - day, timeZone), guess - offsetAt(guess + day, timeZone), guess - offsetAt(guess, timeZone)];
  const valid = candidates.filter((t) => offsetAt(t, timeZone) === guess - t);
  return new Date(valid.length ? Math.min(...valid) : Math.max(...candidates));
}

const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/**
 * Lee una fecha que mandó el modelo o el dashboard. Con zona (`Z` o `-03:00`)
 * se respeta; sin zona ("2026-12-17T09:00" o "2026-12-17") se entiende en la
 * hora local de la persona. Devuelve undefined si no es una fecha.
 */
export function parseDateTime(value: string, timeZone: string): Date | undefined {
  const text = value.trim();
  const local = LOCAL_DATE_TIME.exec(text);
  if (local) {
    const [, y, mo, d, h, mi, s] = local;
    const wall = { year: Number(y), month: Number(mo), day: Number(d), hour: Number(h ?? 0), minute: Number(mi ?? 0), second: Number(s ?? 0) };
    if (wall.month < 1 || wall.month > 12 || wall.day < 1 || wall.day > 31 || wall.hour > 23 || wall.minute > 59) return undefined;
    return fromWallClock(wall, timeZone);
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(text)) return undefined;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** Suma días de calendario manteniendo la hora de reloj local (respeta el horario de verano). */
export function addLocalDays(instant: Date, days: number, timeZone: string): Date {
  const w = wallClock(instant, timeZone);
  const shifted = new Date(Date.UTC(w.year, w.month - 1, w.day + days));
  return fromWallClock(
    { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate(), hour: w.hour, minute: w.minute, second: w.second },
    timeZone,
  );
}

/** Día de la semana local: 0 domingo … 6 sábado. */
export function localWeekday(instant: Date, timeZone: string): number {
  const w = wallClock(instant, timeZone);
  return new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay();
}

/** Inicio del día local que contiene `instant`. */
export function startOfLocalDay(instant: Date, timeZone: string): Date {
  const w = wallClock(instant, timeZone);
  return fromWallClock({ year: w.year, month: w.month, day: w.day, hour: 0, minute: 0 }, timeZone);
}
