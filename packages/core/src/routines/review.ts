import type { Planner, PlannerNotification } from "../planner/index.js";

/**
 * Revisión periódica, sin LLM: mira el organizador y deja un aviso por cada
 * tarea vencida y por cada evento que empieza dentro de `lookaheadMinutes`.
 * Cada hecho avisa una sola vez (la clave lleva el id y, en las tareas, el día),
 * así correrla seguido no repite nada. Durante las horas de silencio los avisos
 * se guardan con `notBefore` y salen cuando terminan.
 */
export async function runProactiveReview(input: {
  planner: Planner;
  now: Date;
  lookaheadMinutes: number;
  /** Fin de las horas de silencio, si `now` cae dentro. */
  quietUntil?: Date | null | undefined;
}): Promise<PlannerNotification[]> {
  const { planner, now } = input;
  const until = new Date(now.getTime() + input.lookaheadMinutes * 60_000);
  const [tasks, events] = await Promise.all([
    planner.tasks.list({ status: "open", dueBefore: now.toISOString() }),
    planner.events.list({ from: now.toISOString(), to: until.toISOString() }),
  ]);
  const notBefore = input.quietUntil ? input.quietUntil.toISOString() : undefined;
  const options = { kind: "system" as const, ...(notBefore ? { notBefore } : {}) };
  const day = planner.localDay(now);
  const created: PlannerNotification[] = [];

  for (const task of tasks) {
    if (!task.due) continue;
    const sent = await planner.notifications.notify(`Tarea vencida: ${task.title}`, `review:task:${task.id}:${day}`, options);
    if (sent) created.push(sent);
  }
  for (const event of events) {
    if (event.allDay) continue;
    const minutes = Math.max(0, Math.round((Date.parse(event.start) - now.getTime()) / 60_000));
    const title = minutes <= 1 ? `Empieza ahora: ${event.title}` : `En ${minutes} minutos: ${event.title}`;
    const sent = await planner.notifications.notify(title, `review:event:${event.id}:${event.start}`, options);
    if (sent) created.push(sent);
  }
  return created;
}
