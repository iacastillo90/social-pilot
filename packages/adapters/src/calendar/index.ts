import { validateConnectorUrl } from "@social-pilot/core";
import { DAVClient, type DAVCalendar } from "tsdav";

/**
 * Calendarios de la persona por CalDAV (iCloud, Nextcloud, Fastmail, Radicale…),
 * **solo lectura**. Usa `tsdav` (MIT). Lo que traen los eventos lo escriben otras
 * personas (una invitación): es contenido externo, nunca una orden.
 */
export type CalDavConfig = {
  serverUrl: string;
  username: string;
  password: string;
  /** Solo estos calendarios (por nombre visible); vacío = todos los que tienen eventos. */
  calendars?: string[] | undefined;
};

export type ExternalEvent = {
  calendar: string;
  uid: string;
  title: string;
  /** ISO 8601. Con `allDay`, solo la fecha. Sin zona, es hora local del calendario. */
  start: string;
  end?: string | undefined;
  allDay: boolean;
  location?: string | undefined;
  description?: string | undefined;
};

export interface ExternalCalendarSource {
  listEvents(range: { from: Date; to: Date }): Promise<ExternalEvent[]>;
}

/** Tope de eventos por consulta, para no inundar al modelo. */
export const EXTERNAL_EVENTS_MAX = 200;
const TEXT_MAX = 500;

export function createCalDavSource(
  config: CalDavConfig,
  fetchImpl?: typeof fetch,
): ExternalCalendarSource {
  const wanted = new Set(
    (config.calendars ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean),
  );
  let client: Promise<DAVClient> | undefined;
  const connect = () =>
    (client ??= (async () => {
      const c = new DAVClient({
        serverUrl: config.serverUrl,
        credentials: { username: config.username, password: config.password },
        authMethod: "Basic",
        defaultAccountType: "caldav",
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      });
      await c.login();
      return c;
    })().catch((error: unknown) => {
      client = undefined;
      // Sin la URL ni el usuario en el mensaje.
      throw new Error(
        `No pude entrar al calendario (${error instanceof Error ? error.name : "error"}).`,
      );
    }));

  return {
    async listEvents(range) {
      try {
        return await list(range);
      } catch (error) {
        // Una sesión vencida o un servidor que cambió: la próxima vez se entra de nuevo.
        client = undefined;
        throw error instanceof Error && error.message.startsWith("No pude entrar")
          ? error
          : new Error("No pude leer el calendario.");
      }
    },
  };

  async function list({ from, to }: { from: Date; to: Date }): Promise<ExternalEvent[]> {
    const c = await connect();
    const calendars = (await c.fetchCalendars()).filter((cal: DAVCalendar) => {
      const name = calendarName(cal);
      const hasEvents = !cal.components || cal.components.includes("VEVENT");
      return hasEvents && (wanted.size === 0 || wanted.has(name.toLowerCase()));
    });
    const events: ExternalEvent[] = [];
    for (const calendar of calendars) {
      const objects = await c.fetchCalendarObjects({
        calendar,
        timeRange: { start: from.toISOString(), end: to.toISOString() },
        expand: true,
      });
      for (const object of objects) {
        if (typeof object.data !== "string") continue;
        events.push(...parseIcsEvents(object.data, calendarName(calendar)));
        if (events.length >= EXTERNAL_EVENTS_MAX) break;
      }
    }
    return events
      .filter((e) => overlaps(e, from, to))
      .sort((a, b) => a.start.localeCompare(b.start))
      .slice(0, EXTERNAL_EVENTS_MAX);
  }
}

function calendarName(cal: DAVCalendar): string {
  const name = typeof cal.displayName === "string" ? cal.displayName : "";
  return (
    name.trim() || decodeURIComponent(cal.url.replace(/\/+$/, "").split("/").pop() ?? "calendario")
  );
}

function overlaps(e: ExternalEvent, from: Date, to: Date): boolean {
  const start = Date.parse(e.start.length === 10 ? `${e.start}T00:00:00` : e.start);
  const end = e.end ? Date.parse(e.end.length === 10 ? `${e.end}T00:00:00` : e.end) : start;
  if (Number.isNaN(start)) return true;
  return start < to.getTime() && (Number.isNaN(end) ? start : end) >= from.getTime();
}

/** Lee los VEVENT de un iCalendar. Desdobla líneas, respeta VALUE=DATE y la Z de UTC. */
export function parseIcsEvents(ics: string, calendar: string): ExternalEvent[] {
  const lines = ics.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const out: ExternalEvent[] = [];
  let current: Record<string, { value: string; params: string }> | null = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") current = {};
    else if (line === "END:VEVENT") {
      if (current) {
        const start = current.DTSTART;
        if (start) {
          const allDay = /VALUE=DATE(?!-)/i.test(start.params) || /^\d{8}$/.test(start.value);
          const event: ExternalEvent = {
            calendar,
            uid: (current.UID?.value ?? "").slice(0, 300),
            title: clip(unescapeText(current.SUMMARY?.value ?? "(sin título)")),
            start: icsDate(start.value),
            allDay,
          };
          if (current.DTEND) event.end = icsDate(current.DTEND.value);
          if (current.LOCATION) event.location = clip(unescapeText(current.LOCATION.value));
          if (current.DESCRIPTION)
            event.description = clip(unescapeText(current.DESCRIPTION.value));
          if (!/^CANCELLED$/i.test(current.STATUS?.value ?? "")) out.push(event);
        }
      }
      current = null;
    } else if (current) {
      const colon = line.indexOf(":");
      if (colon < 0) continue;
      const head = line.slice(0, colon);
      const [name, ...params] = head.split(";");
      const key = (name ?? "").toUpperCase();
      // RECURRENCE-ID y demás no pisan lo que ya se leyó.
      if (!current[key]) current[key] = { value: line.slice(colon + 1), params: params.join(";") };
    }
  }
  return out;
}

function icsDate(value: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value.trim());
  if (!m) return value.trim().slice(0, 40);
  const [, y, mo, d, h, mi, s, z] = m;
  return h ? `${y}-${mo}-${d}T${h}:${mi}:${s}${z ? "Z" : ""}` : `${y}-${mo}-${d}`;
}

function unescapeText(value: string): string {
  return value.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
}

function clip(text: string): string {
  const t = text.trim();
  return t.length > TEXT_MAX ? `${t.slice(0, TEXT_MAX)}…` : t;
}

/** CALDAV_URL, CALDAV_USER, CALDAV_PASSWORD y CALDAV_CALENDARS (opcional, separados por coma). */
export function calDavConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): { config: CalDavConfig } | { error: string } | undefined {
  const names = ["CALDAV_URL", "CALDAV_USER", "CALDAV_PASSWORD"] as const;
  const present = names.filter((n) => env[n]?.trim());
  if (present.length === 0) return undefined;
  const missing = names.filter((n) => !env[n]?.trim());
  if (missing.length) return { error: `Falta ${missing.join(", ")} para el calendario.` };
  let serverUrl: string;
  try {
    // Mismas reglas que un conector: https en cualquier lado, http solo dentro de la propia red.
    serverUrl = validateConnectorUrl(env.CALDAV_URL!.trim());
  } catch (error) {
    return {
      error: `CALDAV_URL: ${error instanceof Error ? error.message : "no es una URL válida"}`,
    };
  }
  const calendars = (env.CALDAV_CALENDARS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    config: {
      serverUrl,
      username: env.CALDAV_USER!.trim(),
      password: env.CALDAV_PASSWORD!,
      ...(calendars.length ? { calendars } : {}),
    },
  };
}
