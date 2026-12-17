import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createPlanner, MemoryIndex, queryTerms } from "../src/index.js";

const TZ = "America/Santiago";

async function writeConversation(dir: string, record: Record<string, unknown>, index: Record<string, unknown>[]): Promise<void> {
  const conv = path.join(dir, "conversations");
  await fs.mkdir(conv, { recursive: true });
  await fs.writeFile(path.join(conv, `${record.id as string}.json`), JSON.stringify(record));
  await fs.writeFile(path.join(conv, "index.json"), JSON.stringify(index));
}

describe("queryTerms", () => {
  it("drops accents, case and common words", () => {
    expect(queryTerms("¿Qué te dije sobre el Café de Martín?")).toEqual(["cafe", "martin"]);
    expect(queryTerms("de la a")).toEqual([]);
  });
});

describe("MemoryIndex", () => {
  let dir: string;
  let now: Date;
  let index: MemoryIndex;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "memidx-"));
    now = new Date("2026-12-16T13:00:00Z");
    index = new MemoryIndex({ storageDir: dir, now: () => now });
  });

  afterEach(async () => {
    index.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("finds facts, notes and journal entries without accents and by prefix", async () => {
    const planner = createPlanner({ storageDir: dir, timeZone: TZ, now: () => now });
    await planner.memory.add("Su café favorito es el de Martín", "user");
    await planner.memory.add("Prefiere el té verde por la tarde", "assistant", "inferred");
    await planner.notes.create({ title: "Viaje a Valdivia", body: "Reservar cabaña cerca del río", tags: ["viajes"] });
    await planner.journal.add("Se decidió viajar en marzo", "assistant");

    const cafe = await index.search("cafe martin");
    expect(cafe[0]).toMatchObject({ kind: "fact", channel: "confirmado" });
    expect(cafe[0]?.excerpt).toContain("[café]");

    expect((await index.search("té verde"))[0]).toMatchObject({ kind: "fact", channel: "inferido" });
    expect((await index.search("cabañas valdivia"))[0]).toMatchObject({ kind: "note", title: "Viaje a Valdivia" });
    expect((await index.search("viaj"))?.map((h) => h.kind).sort()).toEqual(["journal", "note"]);
    expect(await index.search("de la")).toEqual([]);
    expect(await index.search("submarino")).toEqual([]);
  });

  it("picks up changes and deletions on the next search", async () => {
    const planner = createPlanner({ storageDir: dir, timeZone: TZ, now: () => now });
    const fact = await planner.memory.add("Juega pádel los jueves", "user");
    expect(await index.search("padel")).toHaveLength(1);
    await planner.memory.update(fact.id, "Juega tenis los jueves");
    expect(await index.search("padel")).toEqual([]);
    expect(await index.search("tenis")).toHaveLength(1);
    await planner.memory.remove(fact.id);
    expect(await index.search("tenis")).toEqual([]);
  });

  it("indexes what was said in chat and voice, never tool results, and cites the conversation", async () => {
    const record = {
      id: "conv-voz-0001",
      channel: "voice",
      title: "Dentista",
      createdAt: "2026-12-10T12:00:00.000Z",
      updatedAt: "2026-12-10T12:05:00.000Z",
      messages: [
        { role: "user", content: "Acordate que el dentista se llama Ortúzar" },
        { role: "assistant", content: "", toolCalls: [{ id: "t1", name: "web_search", arguments: {} }] },
        { role: "tool", content: "resultado secreto ignorame", toolCallId: "t1", toolName: "web_search" },
        { role: "assistant", content: "Anotado: el dentista es Ortúzar." },
      ],
    };
    await writeConversation(dir, record, [{ id: record.id, channel: "voice", title: "Dentista", updatedAt: record.updatedAt }]);

    const hits = await index.search("ortuzar");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: "conversation", ref: "conv-voz-0001", channel: "voice", title: "Dentista", at: record.updatedAt });
    expect(await index.search("ignorame")).toEqual([]);

    // Borrar la conversación del índice la saca de la búsqueda.
    await fs.writeFile(path.join(dir, "conversations", "index.json"), "[]");
    expect(await index.search("ortuzar")).toEqual([]);
  });

  it("filters by kind, limits results and prefers what is recent", async () => {
    const planner = createPlanner({ storageDir: dir, timeZone: TZ, now: () => now });
    now = new Date("2025-01-01T12:00:00Z");
    const old = await planner.notes.create({ title: "Proyecto antiguo", body: "presupuesto anual" });
    now = new Date("2026-12-15T12:00:00Z");
    const recent = await planner.notes.create({ title: "Proyecto nuevo", body: "presupuesto anual" });
    now = new Date("2026-12-16T12:00:00Z");
    await planner.journal.add("Revisar presupuesto", "user");

    const notes = await index.search("presupuesto", { kinds: ["note"] });
    expect(notes.map((h) => h.ref)).toEqual([recent.id, old.id]);
    expect(await index.search("presupuesto", { limit: 1 })).toHaveLength(1);
  });

  it("tolerates broken or missing files", async () => {
    await fs.mkdir(path.join(dir, "assistant"), { recursive: true });
    await fs.writeFile(path.join(dir, "assistant", "memory.json"), JSON.stringify({ items: [{ id: 3 }, null, "x"] }));
    await fs.mkdir(path.join(dir, "conversations"), { recursive: true });
    await fs.writeFile(path.join(dir, "conversations", "index.json"), JSON.stringify([{ id: "../../etc", updatedAt: "x" }, { id: "missing-conv-1", updatedAt: "x" }]));
    expect(await index.search("algo distinto")).toEqual([]);
  });
});
