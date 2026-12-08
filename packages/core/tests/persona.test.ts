import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createPersonaStore, personaBrief, type PersonaStore } from "../src/index.js";

const T0 = new Date("2026-12-01T10:00:00Z");
const T1 = new Date("2026-12-02T10:00:00Z");

describe("persona store", () => {
  let dir: string;
  let store: PersonaStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "persona-test-"));
    store = createPersonaStore(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("starts empty and without consent", async () => {
    const persona = await store.get();
    expect(persona.sources.consent).toBe(false);
    expect(persona.insights).toEqual([]);
    expect(persona.cv).toBeNull();
    expect(persona.plan.language).toBe("es");
  });

  it("records when consent was given and cleans handles and urls", async () => {
    const persona = await store.setSources(
      {
        consent: true,
        github: "https://github.com/octo-ivan/",
        devto: "@ivan",
        urls: ["https://ivan.example.com", " https://ivan.example.com ", ""],
      },
      T0,
    );
    expect(persona.sources.consentAt).toBe(T0.toISOString());
    expect(persona.sources.github).toBe("octo-ivan");
    expect(persona.sources.devto).toBe("ivan");
    expect(persona.sources.urls).toEqual(["https://ivan.example.com"]);

    const revoked = await store.setSources({ consent: false });
    expect(revoked.sources.consentAt).toBeNull();
  });

  it("replaces findings per source, keeps manual ones and drops dangling insight sources", async () => {
    await store.addFinding({ source: "manual", title: "Charla", text: "Di una charla en PyCon", url: "" });
    let persona = await store.replaceFindings(["github"], [
      { source: "github", url: "https://github.com/x", title: "Perfil", text: "Bio: dev", fetchedAt: T0.toISOString() },
    ]);
    const githubId = persona.findings.find((f) => f.source === "github")!.id;
    await store.setCv({ text: "Ivan, ingeniero", filename: "cv.pdf" });
    await store.applySynthesis([{ kind: "skill", text: "Python", sources: ["cv", githubId] }], { model: "m" });

    persona = await store.replaceFindings(["github"], [
      { source: "github", url: "https://github.com/x", title: "Perfil", text: "Bio: nuevo", fetchedAt: T1.toISOString() },
    ]);
    expect(persona.findings.filter((f) => f.source === "github")).toHaveLength(1);
    expect(persona.findings.find((f) => f.source === "github")!.text).toBe("Bio: nuevo");
    expect(persona.findings.some((f) => f.source === "manual")).toBe(true);
    expect(persona.insights[0]!.sources).toEqual(["cv"]);
  });

  it("re-synthesis replaces llm items but keeps what the human wrote or corrected", async () => {
    await store.setCv({ text: "cv", filename: "cv.txt" });
    let persona = await store.applySynthesis(
      [
        { kind: "skill", text: "Python", sources: ["cv"] },
        { kind: "topic", text: "Datos", sources: ["cv"] },
      ],
      { model: "m1" },
      T0,
    );
    const topic = persona.insights.find((i) => i.kind === "topic")!;
    await store.updateInsight(topic.id, "Ingeniería de datos", T1);
    await store.addInsight({ kind: "interest", text: "Montañismo" });

    persona = await store.applySynthesis(
      [
        { kind: "skill", text: "SQL", sources: ["cv"] },
        { kind: "topic", text: "ingeniería de datos", sources: ["cv"] },
      ],
      { model: "m2" },
    );
    const texts = persona.insights.map((i) => `${i.origin}:${i.kind}:${i.text}`).sort();
    expect(texts).toEqual(["llm:skill:SQL", "manual:interest:Montañismo", "manual:topic:Ingeniería de datos"]);
    expect(persona.synthesis?.model).toBe("m2");
  });

  it("deletes findings, insights and the stored CV text", async () => {
    let persona = await store.addFinding({ source: "manual", title: "Nota", text: "x", url: "" });
    persona = await store.removeFinding(persona.findings[0]!.id);
    expect(persona.findings).toEqual([]);
    await expect(store.removeFinding("f_nope")).rejects.toThrow(/not found/);

    persona = await store.addInsight({ kind: "skill", text: "Go" });
    persona = await store.removeInsight(persona.insights[0]!.id);
    expect(persona.insights).toEqual([]);

    await store.setCv({ text: "texto del cv", filename: "cv.pdf" });
    await store.applySynthesis([{ kind: "skill", text: "Go", sources: ["cv"] }], { model: "m" });
    persona = await store.clearCv();
    expect(persona.cv).toBeNull();
    expect(persona.insights[0]!.sources).toEqual([]);
  });

  it("clamps and dedups the editorial plan and builds a brief for the agent", async () => {
    const persona = await store.setPlan({ topics: ["IA", "ia", " Datos ", ""], postsPerWeek: 40, tone: "cercano" });
    expect(persona.plan.topics).toEqual(["IA", "Datos"]);
    expect(persona.plan.postsPerWeek).toBe(14);

    await store.addInsight({ kind: "summary", text: "Ingeniero de datos en Santiago." });
    const brief = personaBrief(await store.get());
    expect(brief).toContain("Resumen: Ingeniero de datos en Santiago.");
    expect(brief).toContain("Temas del plan editorial: IA, Datos");
    expect(brief).toContain("Tono deseado: cercano");
  });
});
