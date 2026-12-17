/** Lógica pura del Organizador: agrupar, ordenar y nombrar. Sin React. */
import type { JournalEntry, MemoryBlockId, MemoryHit, PlannerEvent, PlannerNotification, PlannerReminder, PlannerTask, ToolDecision } from "./api";

export const REPEAT_LABEL: Record<PlannerReminder["repeat"], string> = {
  none: "Una vez",
  daily: "Todos los días",
  weekdays: "De lunes a viernes",
  weekly: "Cada semana",
};

export const PRIORITY_LABEL: Record<PlannerTask["priority"], string> = { high: "Alta", normal: "Normal", low: "Baja" };

export const DECISION_LABEL: Record<ToolDecision, string> = {
  allow: "Sin preguntar",
  confirm: "Pedir confirmación",
  deny: "No usar",
};

const dayKey = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export type TaskGroup = { id: "late" | "today" | "next" | "someday" | "done"; label: string; tasks: PlannerTask[] };

/** Atrasadas, hoy, próximas, sin fecha y hechas (las hechas, solo las 20 más recientes). */
export function groupTasks(tasks: PlannerTask[], now = new Date()): TaskGroup[] {
  const today = dayKey(now);
  const groups: Record<TaskGroup["id"], PlannerTask[]> = { late: [], today: [], next: [], someday: [], done: [] };
  for (const task of tasks) {
    if (task.status === "done") groups.done.push(task);
    else if (!task.due) groups.someday.push(task);
    else {
      const due = new Date(task.due);
      const key = dayKey(due);
      if (due.getTime() < now.getTime() && key !== today) groups.late.push(task);
      else if (key === today) groups.today.push(task);
      else groups.next.push(task);
    }
  }
  const byDue = (a: PlannerTask, b: PlannerTask) => (a.due ?? "").localeCompare(b.due ?? "");
  groups.late.sort(byDue);
  groups.today.sort(byDue);
  groups.next.sort(byDue);
  groups.done.sort((a, b) => (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt));
  const labels: Record<TaskGroup["id"], string> = { late: "Atrasadas", today: "Hoy", next: "Próximas", someday: "Sin fecha", done: "Hechas" };
  return (Object.keys(groups) as TaskGroup["id"][])
    .map((id) => ({ id, label: labels[id], tasks: id === "done" ? groups.done.slice(0, 20) : groups[id] }))
    .filter((g) => g.tasks.length > 0);
}

/** Eventos agrupados por día local, en orden. */
export function groupEventsByDay(events: PlannerEvent[]): { day: string; events: PlannerEvent[] }[] {
  const map = new Map<string, PlannerEvent[]>();
  for (const event of [...events].sort((a, b) => a.start.localeCompare(b.start))) {
    const key = dayKey(new Date(event.start));
    map.set(key, [...(map.get(key) ?? []), event]);
  }
  return [...map].map(([day, list]) => ({ day, events: list }));
}

/** "9:00 a 10:30" o "Todo el día". */
export function eventTime(event: PlannerEvent): string {
  if (event.allDay) return "Todo el día";
  const time = (iso: string) => new Date(iso).toLocaleTimeString("es", { hour: "numeric", minute: "2-digit" });
  return event.end ? `${time(event.start)} a ${time(event.end)}` : time(event.start);
}

/** Avisos que todavía no se mostraron en esta pestaña (para no repetir el toast). */
export function freshNotifications(list: PlannerNotification[], shown: ReadonlySet<string>): PlannerNotification[] {
  return list.filter((n) => !shown.has(n.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Solo lo que cambió respecto del default, para guardar la política de Ajustes. */
export function policyOverrides(
  tools: { name: string; defaultDecision?: ToolDecision | undefined }[],
  chosen: Record<string, ToolDecision>,
): Record<string, ToolDecision> {
  const out: Record<string, ToolDecision> = {};
  for (const tool of tools) {
    const value = chosen[tool.name];
    if (value && value !== (tool.defaultDecision ?? "confirm")) out[tool.name] = value;
  }
  return out;
}

/* ---------- Memoria ---------- */

/** Igual que MEMORY_BLOCK_MAX_CHARS del servidor. */
export const MEMORY_BLOCK_MAX = 1500;

export const BLOCK_LABEL: Record<MemoryBlockId, { title: string; hint: string }> = {
  persona: { title: "Quién sos", hint: "Nombre, a qué te dedicás, con quién vivís…" },
  preferencias: { title: "Cómo te gustan las cosas", hint: "Respuestas cortas, reuniones a la tarde…" },
  contexto: { title: "En qué andás ahora", hint: "Proyectos y temas de estas semanas" },
};

const CHANNEL_SUFFIX: Record<string, string> = { voice: " por voz", telegram: " por Telegram", chat: " por chat" };

const HIT_KIND: Record<MemoryHit["kind"], string> = { fact: "Recuerdo", journal: "Registro", note: "Nota", conversation: "Conversación" };

/** "Conversación por voz · Dentista · 10 dic.": de dónde sale lo encontrado. */
export function hitSource(hit: MemoryHit): string {
  const parts = [HIT_KIND[hit.kind]];
  if (hit.kind === "conversation" && hit.channel) parts[0] += CHANNEL_SUFFIX[hit.channel] ?? " por chat";
  if (hit.kind === "fact" && hit.channel === "inferido") parts[0] += " inferido";
  if (hit.title) parts.push(hit.title);
  const date = new Date(hit.at);
  if (!Number.isNaN(date.getTime())) parts.push(date.toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" }));
  return parts.join(" · ");
}

/** Parte el fragmento en texto y coincidencias (las coincidencias vienen entre corchetes). */
export function highlightParts(excerpt: string): { text: string; match: boolean }[] {
  const parts: { text: string; match: boolean }[] = [];
  const re = /\[([^\]]+)\]/g;
  let last = 0;
  for (let m = re.exec(excerpt); m; m = re.exec(excerpt)) {
    if (m.index > last) parts.push({ text: excerpt.slice(last, m.index), match: false });
    parts.push({ text: m[1] as string, match: true });
    last = m.index + m[0].length;
  }
  if (last < excerpt.length) parts.push({ text: excerpt.slice(last), match: false });
  return parts;
}

/** Registro agrupado por día, el más reciente primero. */
export function groupJournal(entries: JournalEntry[]): { day: string; entries: JournalEntry[] }[] {
  const byDay = new Map<string, JournalEntry[]>();
  for (const entry of [...entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const list = byDay.get(entry.day) ?? [];
    list.push(entry);
    byDay.set(entry.day, list);
  }
  return [...byDay.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([day, list]) => ({ day, entries: list }));
}
