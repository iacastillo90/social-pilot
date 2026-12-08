import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  compareProfile,
  createProfileStore,
  extractProfileFromCv,
  splitProfileList,
  type Profile,
  type ProfileStore,
} from "@social-pilot/core";

const CV = `Iván Castillo
Data Engineer | Python · SQL · dbt
ivan@example.com
Santiago, Chile
linkedin.com/in/ivancastillo

Resumen
Ingeniero de datos con 8 años de experiencia construyendo plataformas de datos.
Me gusta convertir procesos manuales en pipelines confiables y medibles.

Habilidades
Python, SQL, dbt, Airflow

Experiencia
Data Engineer en Acme (2020 - 2024)
`;

function desired(profile: Profile, patch: Partial<Profile["desired"]>): Profile {
  return { ...profile, desired: { ...profile.desired, ...patch } };
}

describe("extractProfileFromCv", () => {
  it("extracts the visible facts without inventing missing ones", () => {
    const result = extractProfileFromCv(CV);
    expect(result.name).toBe("Iván Castillo");
    expect(result.headline).toBe("Data Engineer | Python · SQL · dbt");
    expect(result.location).toBe("Santiago, Chile");
    expect(result.skills).toBe("Python, SQL, dbt, Airflow");
    expect(result.links).toBe("https://linkedin.com/in/ivancastillo");
    expect(result.about).toContain("Ingeniero de datos");
    expect(result.about).not.toContain("ivan@example.com");
  });

  it("returns nothing for an empty document", () => {
    expect(extractProfileFromCv("   \n  ")).toEqual({});
  });

  it("keeps list parsing tolerant of commas, semicolons and bullets", () => {
    expect(splitProfileList("Python, SQL; dbt • Airflow\nSpark")).toEqual(["Python", "SQL", "dbt", "Airflow", "Spark"]);
  });
});

describe("profile store", () => {
  let dir: string;
  let store: ProfileStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "profile-test-"));
    store = createProfileStore(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("imports a CV into empty fields and records where each fact came from", async () => {
    const now = new Date("2026-12-07T10:00:00.000Z");
    const result = await store.importCv(CV, { mediaId: "m1", filename: "ivan-cv.txt" }, now);

    expect(result.filled).toEqual(["name", "headline", "about", "location", "skills", "links", "experience"]);
    expect(result.skipped).toEqual([]);
    expect(result.extraction.chars).toBe(CV.length);
    expect(result.profile.name).toMatchObject({ value: "Iván Castillo", source: "cv", updatedAt: now.toISOString() });
    expect(result.profile.cv).toEqual({
      mediaId: "m1",
      filename: "ivan-cv.txt",
      importedAt: now.toISOString(),
      chars: CV.length,
    });
  });

  it("does not overwrite a field the human edited by hand", async () => {
    await store.importCv(CV, { mediaId: "m1", filename: "ivan-cv.txt" });
    await store.update({ headline: "Data Engineer · Analytics" }, "manual", new Date("2026-12-07T11:00:00.000Z"));

    const result = await store.importCv(CV, { mediaId: "m2", filename: "ivan-cv-v2.txt" });
    expect(result.profile.headline.value).toBe("Data Engineer · Analytics");
    expect(result.profile.headline.source).toBe("manual");
    expect(result.skipped).toContain("headline");
  });

  it("updates CV-sourced fields on a re-import", async () => {
    await store.importCv(CV, { mediaId: "m1", filename: "ivan-cv.txt" });
    const result = await store.importCv(CV.replace("Data Engineer |", "Senior Data Engineer |"), {
      mediaId: "m2",
      filename: "ivan-cv-v2.txt",
    });
    expect(result.profile.headline.value).toBe("Senior Data Engineer | Python · SQL · dbt");
    expect(result.profile.headline.source).toBe("cv");
    expect(result.filled).toContain("headline");
  });

  it("persists the profile and the desired profile across instances", async () => {
    await store.update({ name: "Iván Castillo" }, "manual", new Date("2026-12-07T10:00:00.000Z"));
    await store.setDesired(
      { headline: "Data Engineer", skills: "Python, dbt" },
      new Date("2026-12-07T12:00:00.000Z"),
    );

    const reloaded = await createProfileStore(dir).get();
    expect(reloaded.name.value).toBe("Iván Castillo");
    expect(reloaded.desired.headline).toBe("Data Engineer");
    expect(reloaded.desired.updatedAt).toBe("2026-12-07T12:00:00.000Z");
  });
});

describe("compareProfile", () => {
  let dir: string;
  let store: ProfileStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "profile-compare-"));
    store = createProfileStore(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("proposes the desired text with a before/after for each mismatched field", async () => {
    await store.update({ headline: "Analista de datos", skills: "Python", about: "" });
    const profile = await store.setDesired({
      headline: "Data Engineer",
      about: "Ingeniero de datos enfocado en pipelines confiables.",
      location: "Santiago, Chile",
      skills: "Python, SQL, dbt",
      roles: "Data Engineering",
    });

    const suggestions = compareProfile(profile);
    expect(suggestions.map((s) => s.field)).toEqual(["headline", "about", "skills", "location"]);
    expect(suggestions[0]).toMatchObject({ before: "Analista de datos", after: "Data Engineer", severity: "improve" });
    expect(suggestions.find((s) => s.field === "skills")?.after).toBe("Python, SQL, dbt");
    expect(suggestions.find((s) => s.field === "skills")?.reason).toContain("SQL, dbt");
    expect(suggestions.find((s) => s.field === "location")?.severity).toBe("missing");
  });

  it("returns no suggestions when the profile already matches the desired one", async () => {
    await store.update({
      headline: "Data Engineer",
      about: "Ingeniero de datos enfocado en pipelines confiables y medibles.",
      location: "Santiago, Chile",
      skills: "Python, SQL",
    });
    const profile = await store.setDesired({
      headline: "Data Engineer",
      about: "Ingeniero de datos enfocado en pipelines confiables y medibles.",
      location: "Santiago, Chile",
      skills: "Python, SQL",
    });

    expect(compareProfile(profile)).toEqual([]);
  });

  it("suggests a short 'about' template from the headline and skills when there is no desired text", async () => {
    const profile = desired(
      await store.update({ headline: "Data Engineer", skills: "Python, SQL" }),
      { roles: "Data Engineering", skills: "Python, SQL, dbt" },
    );

    const about = compareProfile(profile).find((s) => s.field === "about");
    expect(about?.severity).toBe("missing");
    expect(about?.after).toContain("Data Engineer.");
    expect(about?.after).toContain("Data Engineering");
  });
});
