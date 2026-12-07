/** Formatos de fecha y nombres para la interfaz. Funciones puras, sin React. */

/** Quita el canal técnico que agrega la API ("Iván (dashboard)" → "Iván"). */
export function personName(by: string | undefined): string {
  if (!by) return "";
  const name = by.replace(/\s*\((dashboard|cli|mcp)\)\s*$/i, "").trim();
  return name === "sin nombre" ? "" : name;
}

export function formatDate(iso: string | undefined): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("es", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function timeLeft(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "vencida";
  const min = Math.round(ms / 60000);
  if (min < 60) return `vence en ${min} min`;
  const h = Math.round(min / 60);
  if (h < 36) return `vence en ${h} h`;
  return `vence en ${Math.round(h / 24)} días`;
}

/** Quedan menos de 2 horas para decidir: se destaca para que no venza sin verla. */
export function isExpiringSoon(iso: string): boolean {
  const ms = new Date(iso).getTime() - Date.now();
  return ms > 0 && ms < 2 * 60 * 60 * 1000;
}

export function formatDay(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  return new Date(y, m - 1, d).toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long" });
}

/** "mañana a las 9:00", "lunes 14 a las 18:30": cómo se nombra una hora programada. */
export function formatWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("es", { hour: "numeric", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(now)) / 864e5);
  if (diff === 0) return `hoy a las ${time}`;
  if (diff === 1) return `mañana a las ${time}`;
  const label = d.toLocaleDateString("es", diff < 7 ? { weekday: "long", day: "numeric" } : { day: "numeric", month: "long" });
  return `${label} a las ${time}`;
}

/** Sugerencias de horario: mañana 9:00, hoy 18:00 si aún no pasa, y el próximo lunes 9:00. */
export function scheduleSuggestions(now = new Date()): { label: string; at: Date }[] {
  const at = (days: number, h: number) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, h, 0, 0, 0);
    return d;
  };
  const list: { label: string; at: Date }[] = [];
  const tonight = at(0, 18);
  if (tonight.getTime() - now.getTime() > 30 * 60000) list.push({ label: "Hoy, 18:00", at: tonight });
  list.push({ label: "Mañana, 9:00", at: at(1, 9) });
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  if (toMonday > 1) list.push({ label: "Lunes, 9:00", at: at(toMonday, 9) });
  return list;
}

/** Valor para un <input type="datetime-local"> en hora local. */
export function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
