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
