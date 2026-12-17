/**
 * Operación: registros en JSON por línea y tareas periódicas que no se pisan.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** Un logger hijo que agrega estos campos a cada línea. */
  child(fields: LogFields): Logger;
}

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function parseLogLevel(value: string | undefined): LogLevel {
  const level = value?.trim().toLowerCase();
  return level === "debug" || level === "info" || level === "warn" || level === "error" ? level : "info";
}

function serialize(value: unknown): unknown {
  if (value instanceof Error) {
    return { name: value.name, message: value.message, ...(value.stack ? { stack: value.stack } : {}) };
  }
  return value;
}

export type LoggerOptions = {
  service: string;
  level?: LogLevel;
  /** Dónde escribir cada línea; por defecto stdout (warn y error a stderr). */
  write?: (line: string, level: LogLevel) => void;
  now?: () => Date;
};

/**
 * Una línea JSON por evento (`time`, `level`, `service`, `msg` y los campos), lista
 * para `docker compose logs` y para cualquier recolector de registros.
 */
export function createLogger(options: LoggerOptions, base: LogFields = {}): Logger {
  const min = LEVELS[options.level ?? "info"];
  const now = options.now ?? (() => new Date());
  const write =
    options.write ??
    ((line: string, level: LogLevel) => {
      if (level === "warn" || level === "error") process.stderr.write(`${line}\n`);
      else process.stdout.write(`${line}\n`);
    });
  const emit = (level: LogLevel, message: string, fields: LogFields = {}) => {
    if (LEVELS[level] < min) return;
    const entry: LogFields = { time: now().toISOString(), level, service: options.service, msg: message };
    for (const [key, value] of Object.entries({ ...base, ...fields })) {
      if (value !== undefined) entry[key] = serialize(value);
    }
    write(JSON.stringify(entry), level);
  };
  return {
    debug: (m, f) => emit("debug", m, f),
    info: (m, f) => emit("info", m, f),
    warn: (m, f) => emit("warn", m, f),
    error: (m, f) => emit("error", m, f),
    child: (fields) => createLogger(options, { ...base, ...fields }),
  };
}

export type PeriodicTask = {
  name: string;
  run: () => Promise<unknown>;
};

export type PeriodicRunner = {
  /** Corre todas las tareas una vez (las que no estén ya corriendo). */
  tick(): Promise<void>;
  stop(): void;
};

/**
 * Corre tareas cada `intervalMs`. Una tarea que todavía no terminó no vuelve a
 * arrancar: así una red lenta no apila publicaciones ni lecturas del disco.
 */
export function startPeriodic(tasks: PeriodicTask[], intervalMs: number, logger?: Logger): PeriodicRunner {
  const running = new Set<string>();
  const runOne = async (task: PeriodicTask) => {
    if (running.has(task.name)) {
      logger?.debug("periodic task still running, skipped", { task: task.name });
      return;
    }
    running.add(task.name);
    try {
      await task.run();
    } catch (error) {
      logger?.error("periodic task failed", { task: task.name, error });
    } finally {
      running.delete(task.name);
    }
  };
  const tick = async () => {
    await Promise.all(tasks.map(runOne));
  };
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  return { tick, stop: () => clearInterval(timer) };
}

export type ReadinessCheck = { name: string; check: () => Promise<void> };
export type ReadinessResult = { ok: boolean; checks: Record<string, "ok" | "fail"> };

/** Corre los chequeos de disponibilidad; el detalle de una falla va al registro, no a la respuesta. */
export async function checkReadiness(checks: ReadinessCheck[], logger?: Logger): Promise<ReadinessResult> {
  const results: Record<string, "ok" | "fail"> = {};
  await Promise.all(
    checks.map(async ({ name, check }) => {
      try {
        await check();
        results[name] = "ok";
      } catch (error) {
        results[name] = "fail";
        logger?.error("readiness check failed", { check: name, error });
      }
    }),
  );
  return { ok: Object.values(results).every((r) => r === "ok"), checks: results };
}
