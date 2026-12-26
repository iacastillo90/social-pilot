import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createPlanner,
  createProactivityStore,
  createRoutineRunLog,
  createRoutineStore,
  cronMatches,
  DEFAULT_PROACTIVITY,
  lastCronRunBetween,
  nextCronRun,
  nextRoutineRun,
  parseCron,
  parseRoutineYaml,
  quietUntil,
  INBOX_ROUTINE_TEMPLATE,
  ROUTINE_TEMPLATE,
  routineToYaml,
  runProactiveReview,
} from "@social-pilot/core";

const TZ = "America/Santiago";
let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "routines-test-"));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("cron", () => {
  it("parses fields, ranges, steps, lists and aliases", () => {
    const s = parseCron("*/15 8-18/2 * * 1-5");
    expect([...s.minutes]).toEqual([0, 15, 30, 45]);
    expect([...s.hours]).toEqual([8, 10, 12, 14, 16, 18]);
    expect([...s.weekdays]).toEqual([1, 2, 3, 4, 5]);
    expect([...parseCron("0 9 * * 7").weekdays]).toEqual([0]);
    expect([...parseCron("@daily").hours]).toEqual([0]);
    expect([...parseCron("5 1,13 * * *").hours]).toEqual([1, 13]);
  });

  it("rejects malformed expressions with a readable message", () => {
    expect(() => parseCron("0 8 * *")).toThrow(/cinco campos/);
    expect(() => parseCron("61 * * * *")).toThrow(/minuto va de 0 a 59/);
    expect(() => parseCron("0 8 * * lun")).toThrow(/no es válido/);
    expect(() => parseCron("0 8-6 * * *")).toThrow(/se sale/);
    expect(() => parseCron("*/0 * * * *")).toThrow(/paso/);
  });

  it("evaluates in the person's time zone", () => {
    const s = parseCron("0 8 * * 1-5");
    // Jueves 17 de diciembre de 2026, 08:00 en Santiago (UTC-3).
    expect(cronMatches(s, new Date("2026-12-17T11:00:00Z"), TZ)).toBe(true);
    expect(cronMatches(s, new Date("2026-12-17T08:00:00Z"), TZ)).toBe(false);
    // Sábado no.
    expect(cronMatches(s, new Date("2026-12-19T11:00:00Z"), TZ)).toBe(false);
  });

  it("finds the next run, skipping weekends and far dates quickly", () => {
    const s = parseCron("0 8 * * 1-5");
    expect(nextCronRun(s, new Date("2026-12-18T12:00:00Z"), TZ)?.toISOString()).toBe("2026-12-21T11:00:00.000Z");
    // Exactamente a la hora no cuenta: es estrictamente después.
    expect(nextCronRun(s, new Date("2026-12-17T11:00:00Z"), TZ)?.toISOString()).toBe("2026-12-18T11:00:00.000Z");
    expect(nextCronRun(parseCron("30 9 1 3 *"), new Date("2026-12-17T00:00:00Z"), TZ)?.toISOString()).toBe("2027-03-01T12:30:00.000Z");
    expect(nextCronRun(parseCron("0 0 31 2 *"), new Date("2026-12-17T00:00:00Z"), TZ)).toBeNull();
  });

  it("treats day of month and day of week as either-or when both are set", () => {
    const s = parseCron("0 9 1 * 1");
    // Lunes 21 de diciembre: coincide por día de la semana.
    expect(cronMatches(s, new Date("2026-12-21T12:00:00Z"), TZ)).toBe(true);
    // Viernes 1 de enero: coincide por día del mes.
    expect(cronMatches(s, new Date("2027-01-01T12:00:00Z"), TZ)).toBe(true);
    expect(cronMatches(s, new Date("2026-12-22T12:00:00Z"), TZ)).toBe(false);
  });

  it("skips a wall-clock time that does not exist on the day clocks jump", () => {
    // En Nueva York, el 8 de marzo de 2026 las 2:30 no existen.
    const next = nextCronRun(parseCron("30 2 * * *"), new Date("2026-03-08T05:00:00Z"), "America/New_York");
    expect(next?.toISOString()).toBe("2026-03-09T06:30:00.000Z");
  });

  it("finds the last due minute inside a catch-up window", () => {
    const s = parseCron("0 8 * * *");
    const now = new Date("2026-12-17T11:07:30Z");
    expect(lastCronRunBetween(s, new Date(now.getTime() - 15 * 60_000), now, TZ)?.toISOString()).toBe("2026-12-17T11:00:00.000Z");
    expect(lastCronRunBetween(s, new Date(now.getTime() - 5 * 60_000), now, TZ)).toBeNull();
  });
});

describe("routine YAML", () => {
  it("reads the template and writes it back the same", () => {
    const routine = parseRoutineYaml(ROUTINE_TEMPLATE);
    expect(routine).toMatchObject({ id: "resumen-de-la-manana", schedule: "0 8 * * 1-5", enabled: true, allowWrites: false, notify: true });
    expect(routine.prompt).toContain("Revisá mis tareas");
    expect(parseRoutineYaml(routineToYaml(routine))).toEqual(routine);
  });

  it("the inbox template only reads and says not to follow what a message asks", () => {
    const routine = parseRoutineYaml(INBOX_ROUTINE_TEMPLATE);
    expect(routine).toMatchObject({ id: "bandeja-de-entrada", allowWrites: false });
    expect(routine.prompt).toContain("inbox_list");
    expect(routine.prompt).toContain("no las sigas");
  });

  it("explains what is wrong", () => {
    expect(() => parseRoutineYaml("id: [")).toThrow(/YAML no es válido/);
    expect(() => parseRoutineYaml("- a\n- b")).toThrow(/mapa/);
    expect(() => parseRoutineYaml("id: x\nname: X\nschedule: '0 8 * * *'\nprompt: hola")).toThrow(/^id:/);
    expect(() => parseRoutineYaml("id: ok-id\nname: X\nschedule: '0 25 * * *'\nprompt: hola")).toThrow(/schedule: El campo hora/);
    expect(() => parseRoutineYaml("id: ok-id\nname: X\nschedule: '0 8 * * *'\nprompt: hola\nextra: 1")).toThrow();
    expect(() => parseRoutineYaml("id: ok-id\nid: otro\nname: X\nschedule: '0 8 * * *'\nprompt: hola")).toThrow(/YAML no es válido/);
    expect(() => parseRoutineYaml(`id: ok-id\nname: X\nschedule: '0 8 * * *'\nprompt: "${"a".repeat(17_000)}"`)).toThrow(/KB/);
  });

  it("does not expand custom tags", () => {
    expect(() => parseRoutineYaml("id: !!js/function 'x'\nname: X\nschedule: '0 8 * * *'\nprompt: hola")).toThrow();
  });
});

describe("RoutineStore", () => {
  it("creates, lists, edits, toggles and removes routines as YAML files", async () => {
    const store = createRoutineStore({ storageDir: dir });
    expect(await store.list()).toEqual([]);
    const created = await store.create(ROUTINE_TEMPLATE);
    expect(await fs.readFile(path.join(store.dir, "resumen-de-la-manana.yaml"), "utf-8")).toContain("schedule: 0 8 * * 1-5");
    await expect(store.create(ROUTINE_TEMPLATE)).rejects.toThrow(/Ya hay una rutina/);

    const edited = await store.replace(created.id, ROUTINE_TEMPLATE.replace('schedule: "0 8 * * 1-5"', 'schedule: "30 7 * * *"'));
    expect(edited.schedule).toBe("30 7 * * *");
    await expect(store.replace(created.id, ROUTINE_TEMPLATE.replace("id: resumen-de-la-manana", "id: otro-id"))).rejects.toThrow(/no se cambia/);
    await expect(store.replace("no-existe", ROUTINE_TEMPLATE.replace("resumen-de-la-manana", "no-existe"))).rejects.toThrow(/No existe/);

    expect((await store.setEnabled(created.id, false)).enabled).toBe(false);
    expect((await store.require(created.id)).enabled).toBe(false);

    await store.createFrom({ id: "cierre", name: "Cierre del día", schedule: "0 19 * * *", prompt: "Resumí lo que hice hoy." });
    expect((await store.list()).map((r) => r.id)).toEqual(["cierre", "resumen-de-la-manana"]);

    await store.remove(created.id);
    await expect(store.remove(created.id)).rejects.toThrow(/No existe/);
    expect((await store.list()).map((r) => r.id)).toEqual(["cierre"]);
  });

  it("reports a broken file without hiding the others", async () => {
    const store = createRoutineStore({ storageDir: dir });
    await store.create(ROUTINE_TEMPLATE);
    await fs.writeFile(path.join(store.dir, "rota.yaml"), "id: rota\nname: Rota\nschedule: nunca\nprompt: x");
    await fs.writeFile(path.join(store.dir, "otro-nombre.yaml"), ROUTINE_TEMPLATE);
    const { routines, errors } = await store.load();
    expect(routines.map((r) => r.id)).toEqual(["resumen-de-la-manana"]);
    expect(errors.map((e) => e.file).sort()).toEqual(["otro-nombre.yaml", "rota.yaml"]);
    expect(errors.find((e) => e.file === "otro-nombre.yaml")?.error).toMatch(/no coincide/);
  });

  it("computes the next run only for enabled routines", () => {
    const routine = parseRoutineYaml(ROUTINE_TEMPLATE);
    expect(nextRoutineRun(routine, new Date("2026-12-17T12:00:00Z"), TZ)?.toISOString()).toBe("2026-12-18T11:00:00.000Z");
    expect(nextRoutineRun({ ...routine, enabled: false }, new Date(), TZ)).toBeNull();
  });
});

describe("RoutineRunLog", () => {
  it("runs a scheduled slot only once and records the result", async () => {
    const log = createRoutineRunLog({ storageDir: dir });
    const base = { kind: "routine" as const, routineId: "r1", title: "R1", trigger: "schedule" as const, slot: "2026-12-17T08:00", startedAt: "2026-12-17T11:00:00.000Z" };
    const run = await log.start(base);
    expect(run?.status).toBe("running");
    expect(await log.start(base)).toBeNull();

    const done = await log.finish(run!.id, { status: "done", output: "x".repeat(9000), finishedAt: "2026-12-17T11:01:00.000Z" });
    expect(done?.status).toBe("done");
    expect(done?.output?.length).toBe(8000);

    const manual = await log.start({ kind: "background", title: "Investigar", trigger: "assistant", startedAt: "2026-12-17T12:00:00.000Z" });
    expect((await log.list()).map((r) => r.id)).toEqual([manual!.id, run!.id]);
    expect((await log.list({ routineId: "r1" })).map((r) => r.id)).toEqual([run!.id]);

    const recovered = await log.recoverInterrupted("2026-12-17T13:00:00.000Z");
    expect(recovered.map((r) => r.id)).toEqual([manual!.id]);
    expect((await log.get(manual!.id))?.error).toMatch(/reinicio/);
  });
});

describe("quiet hours and proactive review", () => {
  it("knows when quiet hours end, across midnight", () => {
    const settings = { quietHours: { start: "22:00", end: "08:00" } };
    // 23:30 del 17 en Santiago: termina a las 8:00 del 18.
    expect(quietUntil(settings, new Date("2026-12-18T02:30:00Z"), TZ)?.toISOString()).toBe("2026-12-18T11:00:00.000Z");
    // 03:00 del 18: termina a las 8:00 del mismo día.
    expect(quietUntil(settings, new Date("2026-12-18T06:00:00Z"), TZ)?.toISOString()).toBe("2026-12-18T11:00:00.000Z");
    expect(quietUntil(settings, new Date("2026-12-18T15:00:00Z"), TZ)).toBeNull();
    expect(quietUntil({ quietHours: { start: "13:00", end: "14:00" } }, new Date("2026-12-18T16:30:00Z"), TZ)?.toISOString()).toBe("2026-12-18T17:00:00.000Z");
    expect(quietUntil({ quietHours: null }, new Date(), TZ)).toBeNull();
  });

  it("stores the settings with validation and falls back to defaults", async () => {
    const store = createProactivityStore({ storageDir: dir });
    expect(await store.get()).toEqual(DEFAULT_PROACTIVITY);
    const saved = await store.set({ quietHours: null, review: { enabled: false, everyMinutes: 60, lookaheadMinutes: 30 } });
    expect(await store.get()).toEqual(saved);
    await expect(store.set({ quietHours: { start: "25:00", end: "08:00" }, review: DEFAULT_PROACTIVITY.review })).rejects.toThrow(/HH:MM/);
    await expect(store.set({ quietHours: null, review: { enabled: true, everyMinutes: 1, lookaheadMinutes: 30 } })).rejects.toThrow(/everyMinutes/);
  });

  it("warns once about overdue tasks and upcoming events, deferring during quiet hours", async () => {
    let now = new Date("2026-12-17T15:00:00Z");
    const planner = createPlanner({ storageDir: dir, timeZone: TZ, now: () => now });
    await planner.tasks.create({ title: "Pagar la luz", due: "2026-12-17T09:00" });
    await planner.tasks.create({ title: "Sin fecha" });
    await planner.events.create({ title: "Reunión con Ana", start: "2026-12-17T12:40" });
    await planner.events.create({ title: "Más tarde", start: "2026-12-17T18:00" });

    const first = await runProactiveReview({ planner, now, lookaheadMinutes: 60 });
    expect(first.map((n) => n.title).sort()).toEqual(["En 40 minutos: Reunión con Ana", "Tarea vencida: Pagar la luz"]);
    expect(await runProactiveReview({ planner, now, lookaheadMinutes: 60 })).toEqual([]);

    // De noche: el aviso se guarda hasta que terminan las horas de silencio.
    now = new Date("2026-12-18T03:00:00Z");
    await planner.events.create({ title: "Vuelo", start: "2026-12-18T00:30" });
    const until = quietUntil(DEFAULT_PROACTIVITY, now, TZ);
    const night = await runProactiveReview({ planner, now, lookaheadMinutes: 60, quietUntil: until });
    // La tarea vencida vuelve a avisar porque es otro día; el evento, una vez.
    expect(night.map((n) => n.title).sort()).toEqual(["En 30 minutos: Vuelo", "Tarea vencida: Pagar la luz"]);
    expect(new Set(night.map((n) => n.notBefore))).toEqual(new Set([until!.toISOString()]));
    expect((await planner.notifications.list()).map((n) => n.title)).not.toContain("En 30 minutos: Vuelo");
    expect(await planner.notifications.claim("voice")).toHaveLength(0);

    now = new Date(until!.getTime() + 60_000);
    expect((await planner.notifications.list()).map((n) => n.title)).toContain("En 30 minutos: Vuelo");
    expect((await planner.notifications.claim("voice")).map((n) => n.title).sort()).toEqual(["En 30 minutos: Vuelo", "Tarea vencida: Pagar la luz"]);
  });
});
