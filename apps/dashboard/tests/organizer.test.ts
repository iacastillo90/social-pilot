import { describe, expect, it } from "vitest";

import type { PlannerEvent, PlannerTask } from "../src/api";
import { eventTime, freshNotifications, groupEventsByDay, groupJournal, groupTasks, highlightParts, hitSource, policyOverrides } from "../src/organizer";

const task = (id: string, extra: Partial<PlannerTask> = {}): PlannerTask => ({
  id,
  title: id,
  priority: "normal",
  status: "open",
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...extra,
});

describe("organizer helpers", () => {
  it("groups tasks into late, today, next, someday and done", () => {
    const now = new Date(2026, 11, 16, 12, 0);
    const at = (d: number, h: number) => new Date(2026, 11, d, h, 0).toISOString();
    const groups = groupTasks(
      [
        task("ayer", { due: at(15, 9) }),
        task("hoy-temprano", { due: at(16, 9) }),
        task("hoy-tarde", { due: at(16, 18) }),
        task("viernes", { due: at(18, 9) }),
        task("algun-dia"),
        task("lista", { status: "done", completedAt: at(16, 8) }),
      ],
      now,
    );
    expect(groups.map((g) => [g.id, g.tasks.map((t) => t.id)])).toEqual([
      ["late", ["ayer"]],
      ["today", ["hoy-temprano", "hoy-tarde"]],
      ["next", ["viernes"]],
      ["someday", ["algun-dia"]],
      ["done", ["lista"]],
    ]);
  });

  it("groups events by local day and names their time", () => {
    const event = (id: string, start: Date, extra: Partial<PlannerEvent> = {}): PlannerEvent => ({
      id,
      title: id,
      start: start.toISOString(),
      allDay: false,
      createdAt: "",
      updatedAt: "",
      ...extra,
    });
    const days = groupEventsByDay([
      event("b", new Date(2026, 11, 17, 15, 0)),
      event("a", new Date(2026, 11, 17, 9, 0), { end: new Date(2026, 11, 17, 10, 30).toISOString() }),
      event("c", new Date(2026, 11, 18, 0, 0), { allDay: true }),
    ]);
    expect(days.map((d) => [d.day, d.events.map((e) => e.id)])).toEqual([
      ["2026-12-17", ["a", "b"]],
      ["2026-12-18", ["c"]],
    ]);
    expect(eventTime(days[1]!.events[0]!)).toBe("Todo el día");
    expect(eventTime(days[0]!.events[0]!)).toMatch(/9:00.* a 10:30/);
  });

  it("shows each notification once and saves only what differs from the default", () => {
    const n = (id: string, createdAt: string) => ({ id, kind: "reminder" as const, title: id, refId: "r", createdAt });
    expect(freshNotifications([n("2", "2026-12-16T10:00:00Z"), n("1", "2026-12-16T09:00:00Z"), n("3", "x")], new Set(["3"])).map((x) => x.id)).toEqual([
      "1",
      "2",
    ]);
    expect(
      policyOverrides(
        [
          { name: "web_search", defaultDecision: "allow" },
          { name: "task_delete", defaultDecision: "confirm" },
          { name: "note_create", defaultDecision: "allow" },
        ],
        { web_search: "deny", task_delete: "confirm", note_create: "allow" },
      ),
    ).toEqual({ web_search: "deny" });
  });
});

describe("memory helpers", () => {
  it("says where a search hit comes from", () => {
    const at = new Date(2026, 11, 10, 12).toISOString();
    expect(hitSource({ kind: "conversation", ref: "c", excerpt: "", at, channel: "voice", title: "Dentista", score: 1 })).toMatch(/^Conversación por voz · Dentista · 10/);
    expect(hitSource({ kind: "conversation", ref: "c", excerpt: "", at, channel: "telegram", score: 1 })).toMatch(/^Conversación por Telegram · 10/);
    expect(hitSource({ kind: "fact", ref: "m", excerpt: "", at, channel: "inferido", score: 1 })).toMatch(/^Recuerdo inferido · 10/);
    expect(hitSource({ kind: "journal", ref: "j", excerpt: "", at: "x", score: 1 })).toBe("Registro");
  });

  it("splits the excerpt into plain text and matches", () => {
    expect(highlightParts("Su [café] favorito es de [Martín]…")).toEqual([
      { text: "Su ", match: false },
      { text: "café", match: true },
      { text: " favorito es de ", match: false },
      { text: "Martín", match: true },
      { text: "…", match: false },
    ]);
    expect(highlightParts("sin coincidencias")).toEqual([{ text: "sin coincidencias", match: false }]);
  });

  it("groups the journal by day, newest first", () => {
    const entry = (id: string, day: string, createdAt: string) => ({ id, day, text: id, source: "user" as const, createdAt });
    const groups = groupJournal([entry("a", "2026-12-15", "2026-12-15T12:00:00Z"), entry("b", "2026-12-16", "2026-12-16T12:00:00Z"), entry("c", "2026-12-16", "2026-12-16T15:00:00Z")]);
    expect(groups.map((g) => [g.day, g.entries.map((e) => e.id)])).toEqual([
      ["2026-12-16", ["c", "b"]],
      ["2026-12-15", ["a"]],
    ]);
  });
});
