import {
  lastCronRunBetween,
  nextRoutineRun,
  parseCron,
  quietUntil,
  ROUTINE_ID_PATTERN,
  runProactiveReview,
  wallClock,
  type Logger,
  type Planner,
  type ProactivityStore,
  type Routine,
  type RoutineRun,
  type RoutineRunLog,
  type RoutineStore,
} from "@social-pilot/core";

import type { Assistant } from "./assistant.js";
import type { ToolInfo, ToolProvider } from "./tools.js";

/** Herramientas que lanzan trabajo nuevo: una corrida sin la persona no las ve. */
const SPAWNING_TOOLS = new Set(["background_task_start", "routine_create"]);

export class RoutineBusyError extends Error {
  override name = "RoutineBusyError";
}

export class RoutineNotReadyError extends Error {
  override name = "RoutineNotReadyError";
}

export type RoutineEngineOptions = {
  assistant: Pick<Assistant, "respond">;
  routines: RoutineStore;
  runs: RoutineRunLog;
  proactivity: ProactivityStore;
  planner: Planner;
  timeZone: string;
  /** Si el LLM está configurado. Sin él no corre nada (la revisión periódica sí, no lo usa). */
  ready?: () => Promise<boolean>;
  logger?: Logger;
  now?: () => Date;
  /** Corridas a la vez (default 2). */
  maxConcurrent?: number;
  /** Tope de una corrida (default 10 minutos). */
  runTimeoutMs?: number;
  /** Al arrancar, cuánto hacia atrás se recupera una corrida perdida (default 10 minutos). */
  catchUpMs?: number;
};

export type RoutineView = Routine & { nextRunAt: string | null; lastRun: RoutineRun | null; running: boolean };

/**
 * Motor de rutinas y tareas en segundo plano. `tick()` lo llama el programador
 * de la API cada 30 s: corre la revisión periódica y lanza las rutinas cuyo
 * minuto llegó. Cada corrida es un turno del asistente en su propia
 * conversación, sin la persona: solo herramientas de lectura (salvo que la
 * rutina permita escribir), nada que pida un "sí" y nada que lance más trabajo.
 * El resultado queda en el historial y en un aviso, que respeta las horas de silencio.
 */
export class RoutineEngine {
  private readonly options: RoutineEngineOptions;
  private readonly running = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private lastTickAt: number | null = null;
  private lastReviewAt = 0;
  private closed = false;
  private recovery: Promise<RoutineRun[]> | null = null;

  constructor(options: RoutineEngineOptions) {
    this.options = options;
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  /**
   * Corridas que quedaron a medias por un reinicio: se marcan fallidas. Corre una
   * sola vez, antes de lanzar nada, así nunca toca una corrida de este proceso.
   */
  recover(): Promise<RoutineRun[]> {
    this.recovery ??= this.options.runs.recoverInterrupted(this.now().toISOString());
    return this.recovery;
  }

  async tick(): Promise<{ started: RoutineRun[]; reviewed: number }> {
    if (this.closed) return { started: [], reviewed: 0 };
    await this.recover();
    const now = this.now();
    const since = new Date(this.lastTickAt ?? now.getTime() - (this.options.catchUpMs ?? 10 * 60_000));
    this.lastTickAt = now.getTime();
    const settings = await this.options.proactivity.get();

    let reviewed = 0;
    if (settings.review.enabled && now.getTime() - this.lastReviewAt >= settings.review.everyMinutes * 60_000) {
      this.lastReviewAt = now.getTime();
      const created = await runProactiveReview({
        planner: this.options.planner,
        now,
        lookaheadMinutes: settings.review.lookaheadMinutes,
        quietUntil: quietUntil(settings, now, this.options.timeZone),
      });
      reviewed = created.length;
    }

    const started: RoutineRun[] = [];
    if (this.options.ready && !(await this.options.ready())) return { started, reviewed };
    for (const routine of await this.options.routines.list()) {
      if (!routine.enabled || this.running.has(routine.id)) continue;
      if (this.running.size >= this.maxConcurrent) break;
      const due = lastCronRunBetween(parseCron(routine.schedule), since, now, this.options.timeZone);
      if (!due) continue;
      const run = await this.options.runs.start({
        kind: "routine",
        routineId: routine.id,
        title: routine.name,
        trigger: "schedule",
        slot: slotKey(due, this.options.timeZone),
        startedAt: now.toISOString(),
      });
      if (!run) continue; // ese minuto ya se corrió (otro proceso o un reinicio)
      this.launch(run, routine.id, routine.prompt, { allowWrites: routine.allowWrites, notify: routine.notify });
      started.push(run);
    }
    return { started, reviewed };
  }

  /** Corre una rutina ya, fuera de horario (botón del dashboard). */
  async runNow(id: string): Promise<RoutineRun> {
    const routine = await this.options.routines.require(id);
    await this.assertCanStart(routine.id);
    const run = await this.options.runs.start({ kind: "routine", routineId: routine.id, title: routine.name, trigger: "manual", startedAt: this.now().toISOString() });
    this.launch(run!, routine.id, routine.prompt, { allowWrites: routine.allowWrites, notify: true });
    return run!;
  }

  /** Una tarea larga que el asistente lanza para no hacer esperar a la persona. Solo lee. */
  async startBackground(input: { title: string; instructions: string }): Promise<RoutineRun> {
    const title = input.title.trim().slice(0, 120) || "Tarea en segundo plano";
    const instructions = input.instructions.trim();
    if (!instructions) throw new RoutineBusyError("Faltan las instrucciones de la tarea.");
    await this.assertCanStart();
    const run = await this.options.runs.start({ kind: "background", title, trigger: "assistant", startedAt: this.now().toISOString() });
    this.launch(run!, run!.id, instructions, { allowWrites: false, notify: true });
    return run!;
  }

  /** Rutinas con su próxima corrida y la última, para el dashboard y el asistente. */
  async view(): Promise<{ routines: RoutineView[]; errors: { file: string; error: string }[] }> {
    const now = this.now();
    const [{ routines, errors }, runs] = await Promise.all([this.options.routines.load(), this.options.runs.list({ limit: 300 })]);
    return {
      routines: routines.map((routine) => ({
        ...routine,
        nextRunAt: nextRoutineRun(routine, now, this.options.timeZone)?.toISOString() ?? null,
        lastRun: runs.find((r) => r.routineId === routine.id) ?? null,
        running: this.running.has(routine.id),
      })),
      errors,
    };
  }

  /** Espera a que terminen las corridas en curso (pruebas y apagado). */
  async idle(): Promise<void> {
    while (this.running.size) await Promise.all([...this.running.values()].map((r) => r.done));
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const { controller } of this.running.values()) controller.abort(new Error("El servicio se está apagando."));
    await this.idle();
  }

  private get maxConcurrent(): number {
    return this.options.maxConcurrent ?? 2;
  }

  private async assertCanStart(key?: string): Promise<void> {
    if (this.closed) throw new RoutineBusyError("El servicio se está apagando.");
    await this.recover();
    if (key !== undefined && this.running.has(key)) throw new RoutineBusyError("Esa rutina ya está corriendo.");
    if (this.running.size >= this.maxConcurrent) throw new RoutineBusyError("Ya hay demasiadas tareas corriendo; probá en un rato.");
    if (this.options.ready && !(await this.options.ready())) {
      throw new RoutineNotReadyError("Configurá el asistente en Ajustes antes de correr rutinas.");
    }
  }

  private launch(run: RoutineRun, key: string, prompt: string, options: { allowWrites: boolean; notify: boolean }): void {
    const controller = new AbortController();
    const timeoutMs = this.options.runTimeoutMs ?? 10 * 60_000;
    const timer = setTimeout(() => controller.abort(new Error(`Tardó más de ${Math.round(timeoutMs / 60_000)} minutos y se cortó.`)), timeoutMs);
    timer.unref?.();
    const done = this.execute(run, prompt, options, controller.signal).finally(() => {
      clearTimeout(timer);
      this.running.delete(key);
    });
    this.running.set(key, { controller, done });
  }

  private async execute(run: RoutineRun, prompt: string, options: { allowWrites: boolean; notify: boolean }, signal: AbortSignal): Promise<void> {
    const { runs, logger } = this.options;
    let outcome: { ok: true; text: string } | { ok: false; error: string };
    try {
      const result = await this.options.assistant.respond({
        channel: "routine",
        text: prompt,
        conversationId: run.id,
        createIfMissing: true,
        unattended: true,
        toolFilter: (tool: ToolInfo) => !SPAWNING_TOOLS.has(tool.name) && (options.allowWrites || tool.annotations?.readOnlyHint === true),
        signal,
      });
      outcome = { ok: true, text: result.text.trim() || "(La corrida terminó sin texto.)" };
      await runs.finish(run.id, { status: "done", output: outcome.text, conversationId: result.conversationId, finishedAt: this.now().toISOString() });
    } catch (error) {
      const reason = signal.aborted ? signal.reason : error;
      outcome = { ok: false, error: reason instanceof Error ? reason.message : String(reason) };
      logger?.warn("routine run failed", { runId: run.id, routineId: run.routineId, error: outcome.error });
      await runs.finish(run.id, { status: "failed", error: outcome.error, finishedAt: this.now().toISOString() }).catch(() => undefined);
    }
    if (!options.notify) return;
    try {
      const settings = await this.options.proactivity.get();
      const until = quietUntil(settings, this.now(), this.options.timeZone);
      const title = outcome.ok ? `${run.title}: ${firstLine(outcome.text)}` : `No se pudo completar «${run.title}»: ${firstLine(outcome.error)}`;
      await this.options.planner.notifications.notify(title, run.id, { kind: "routine", ...(until ? { notBefore: until.toISOString() } : {}) });
    } catch (error) {
      logger?.warn("routine notification failed", { runId: run.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
}

/** Minuto programado en hora local: identifica la corrida para no repetirla. */
function slotKey(instant: Date, timeZone: string): string {
  const w = wallClock(instant, timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${w.year}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}`;
}

function firstLine(text: string, max = 200): string {
  const line =
    text
      .split("\n")
      .map((l) => l.replace(/^[#>*\-\s]+/, "").replace(/\*\*/g, "").trim())
      .find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Id de rutina a partir de su nombre ("Resumen de la mañana" → "resumen-de-la-manana"). */
export function routineIdFrom(name: string): string {
  const slug = name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  const id = /^[a-z]/.test(slug) ? slug : `rutina-${slug}`.slice(0, 40).replace(/-+$/, "");
  return ROUTINE_ID_PATTERN.test(id) ? id : "rutina";
}

const json = (value: unknown) => JSON.stringify(value);

const ROUTINE_TOOLS: ToolInfo[] = [
  {
    name: "background_task_start",
    description:
      "Lanza una tarea larga en segundo plano (investigar un tema, comparar opciones, armar un informe) para no hacer esperar a la persona. Corre sola, solo con herramientas de lectura, y al terminar deja un aviso con el resultado. Devuelve su id.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Nombre corto de la tarea, para el aviso.", maxLength: 120 },
        instructions: { type: "string", description: "Qué hay que hacer, completo: la tarea corre sin esta conversación.", maxLength: 4000 },
      },
      required: ["title", "instructions"],
      additionalProperties: false,
    },
    annotations: { title: "Tarea en segundo plano", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "background_task_list",
    description: "Lista las últimas rutinas y tareas en segundo plano con su estado y el comienzo de su resultado.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "Tareas en segundo plano", readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "routine_list",
    description: "Lista las rutinas programadas: cuándo corren, si están encendidas y su próxima corrida.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "Rutinas", readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "routine_create",
    description:
      'Crea una rutina: un pedido que corre solo a una hora fija y deja su resultado como aviso, sin publicar nada. `schedule` es un cron de cinco campos en la hora local de la persona: "0 8 * * 1-5" es de lunes a viernes a las 8:00, "30 19 * * *" todos los días a las 19:30, "0 9 * * 1" los lunes a las 9.',
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: 80 },
        schedule: { type: "string", description: "Cron de cinco campos: minuto hora día-del-mes mes día-de-la-semana." },
        prompt: { type: "string", description: "Qué se le pide al asistente cada vez, completo.", maxLength: 4000 },
      },
      required: ["name", "schedule", "prompt"],
      additionalProperties: false,
    },
    // Crea trabajo que corre solo y gasta el modelo: pide un "sí".
    annotations: { title: "Crear rutina", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
];

/** Suma las herramientas de rutinas y tareas en segundo plano a las del asistente. */
export function withRoutineTools(
  base: ToolProvider,
  engine: Pick<RoutineEngine, "startBackground" | "view">,
  store: RoutineStore,
  runs: RoutineRunLog,
): ToolProvider {
  const names = new Set(ROUTINE_TOOLS.map((t) => t.name));
  return {
    async listTools(options) {
      const own = await base.listTools(options);
      const taken = new Set(own.map((t) => t.name));
      return [...own, ...ROUTINE_TOOLS.filter((t) => !taken.has(t.name))];
    },
    async callTool(name, args, options) {
      if (!names.has(name)) return base.callTool(name, args, options);
      const text = (key: string, max: number) => (typeof args[key] === "string" ? (args[key] as string).slice(0, max) : "");
      switch (name) {
        case "background_task_start": {
          const run = await engine.startBackground({ title: text("title", 120), instructions: text("instructions", 4000) });
          return json({ id: run.id, status: run.status, message: "Quedó corriendo en segundo plano; cuando termine aparece un aviso con el resultado." });
        }
        case "background_task_list": {
          const list = await runs.list({ limit: 10 });
          return json(
            list.map((r) => ({
              id: r.id,
              title: r.title,
              kind: r.kind,
              status: r.status,
              startedAt: r.startedAt,
              ...(r.output ? { output: r.output.slice(0, 500) } : {}),
              ...(r.error ? { error: r.error } : {}),
            })),
          );
        }
        case "routine_list": {
          const { routines } = await engine.view();
          return json(routines.map((r) => ({ id: r.id, name: r.name, schedule: r.schedule, enabled: r.enabled, nextRunAt: r.nextRunAt })));
        }
        default: {
          const routine = await store.createFrom({ id: routineIdFrom(text("name", 80)), name: text("name", 80), schedule: text("schedule", 100), prompt: text("prompt", 4000) });
          return json({ id: routine.id, name: routine.name, schedule: routine.schedule, message: "Rutina creada. Se puede ver, editar o apagar en el Organizador, sección Rutinas." });
        }
      }
    },
  };
}
