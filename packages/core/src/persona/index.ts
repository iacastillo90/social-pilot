import crypto from "node:crypto";
import path from "node:path";

import { loadConfig } from "../config/index.js";
import { NotFoundError, ValidationError } from "../errors.js";
import { readJsonFile, withFileLock, writeJsonFile } from "../storage/index.js";

/**
 * Perfil formal de la persona (Fase 2): lo que el asistente sabe de ella para
 * escribir con su voz. Junta el texto del CV, la información pública que la
 * propia persona autorizó buscar y lo que el LLM sintetizó a partir de eso.
 * Cada dato guarda su fuente y fecha, y el humano puede corregirlo o borrarlo.
 * Nada de esto publica: los borradores que salen de aquí entran a la cola de
 * aprobación como cualquier otro.
 */

export const FINDING_SOURCES = ["github", "devto", "website", "wikipedia", "manual"] as const;
export type FindingSource = (typeof FINDING_SOURCES)[number];

export const INSIGHT_KINDS = [
  "summary",
  "headline",
  "experience",
  "education",
  "skill",
  "achievement",
  "topic",
  "interest",
  "tone",
] as const;
export type InsightKind = (typeof INSIGHT_KINDS)[number];

export type PersonaSources = {
  /** La persona confirmó que busca información pública sobre sí misma. */
  consent: boolean;
  consentAt: string | null;
  github: string;
  devto: string;
  wikipedia: string;
  urls: string[];
  updatedAt: string;
};

export type Finding = {
  id: string;
  source: FindingSource;
  url: string;
  title: string;
  text: string;
  fetchedAt: string;
};

export type Insight = {
  id: string;
  kind: InsightKind;
  text: string;
  /** "cv", "manual" o el id de un hallazgo público. */
  sources: string[];
  /** llm: lo propuso el asistente; manual: lo escribió o corrigió el humano. */
  origin: "llm" | "manual";
  createdAt: string;
  updatedAt: string;
};

export type EditorialPlan = {
  topics: string[];
  postsPerWeek: number;
  tone: string;
  audience: string;
  language: string;
  updatedAt: string;
};

export type PersonaCv = { text: string; filename: string; importedAt: string };

export type Persona = {
  sources: PersonaSources;
  findings: Finding[];
  insights: Insight[];
  plan: EditorialPlan;
  cv: PersonaCv | null;
  synthesis: { at: string; model: string } | null;
  updatedAt: string;
};

export type InsightInput = { kind: InsightKind; text: string; sources: string[] };

export type SourcesPatch = Partial<Pick<PersonaSources, "consent" | "github" | "devto" | "wikipedia" | "urls">>;
export type PlanPatch = Partial<Omit<EditorialPlan, "updatedAt">>;

export interface PersonaStore {
  get(): Promise<Persona>;
  setSources(patch: SourcesPatch, now?: Date): Promise<Persona>;
  /** Reemplaza los hallazgos de las fuentes indicadas; los manuales se conservan. */
  replaceFindings(sources: FindingSource[], findings: Omit<Finding, "id">[], now?: Date): Promise<Persona>;
  addFinding(finding: Omit<Finding, "id" | "fetchedAt">, now?: Date): Promise<Persona>;
  removeFinding(id: string): Promise<Persona>;
  setCv(cv: { text: string; filename: string }, now?: Date): Promise<Persona>;
  clearCv(): Promise<Persona>;
  /** Reemplaza lo que propuso el LLM; lo que el humano escribió o corrigió se conserva. */
  applySynthesis(insights: InsightInput[], meta: { model: string }, now?: Date): Promise<Persona>;
  addInsight(input: { kind: InsightKind; text: string }, now?: Date): Promise<Persona>;
  updateInsight(id: string, text: string, now?: Date): Promise<Persona>;
  removeInsight(id: string): Promise<Persona>;
  setPlan(patch: PlanPatch, now?: Date): Promise<Persona>;
}

export class PersonaNotFoundError extends NotFoundError {
  constructor(what: string, id: string) {
    super(`${what} not found: ${id}`);
    this.name = "PersonaNotFoundError";
  }
}

export const PERSONA_LIMITS = {
  insightText: 2_000,
  findingText: 4_000,
  findingTitle: 300,
  cvText: 200_000,
  topics: 20,
  topic: 120,
  urls: 10,
  insights: 200,
  findings: 100,
} as const;

const EPOCH = new Date(0).toISOString();

function emptySources(): PersonaSources {
  return { consent: false, consentAt: null, github: "", devto: "", wikipedia: "", urls: [], updatedAt: EPOCH };
}

function emptyPlan(): EditorialPlan {
  return { topics: [], postsPerWeek: 2, tone: "", audience: "", language: "es", updatedAt: EPOCH };
}

export function emptyPersona(): Persona {
  return {
    sources: emptySources(),
    findings: [],
    insights: [],
    plan: emptyPlan(),
    cv: null,
    synthesis: null,
    updatedAt: EPOCH,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const str = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const strList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

export function normalizePersona(value: unknown): Persona {
  const raw = asRecord(value);
  const persona = emptyPersona();

  const s = asRecord(raw.sources);
  persona.sources = {
    consent: s.consent === true,
    consentAt: typeof s.consentAt === "string" ? s.consentAt : null,
    github: str(s.github),
    devto: str(s.devto),
    wikipedia: str(s.wikipedia),
    urls: strList(s.urls),
    updatedAt: str(s.updatedAt, EPOCH),
  };

  persona.findings = (Array.isArray(raw.findings) ? raw.findings : [])
    .map(asRecord)
    .filter((f) => typeof f.id === "string" && FINDING_SOURCES.includes(f.source as FindingSource))
    .map((f) => ({
      id: str(f.id),
      source: f.source as FindingSource,
      url: str(f.url),
      title: str(f.title),
      text: str(f.text),
      fetchedAt: str(f.fetchedAt, EPOCH),
    }));

  persona.insights = (Array.isArray(raw.insights) ? raw.insights : [])
    .map(asRecord)
    .filter((i) => typeof i.id === "string" && INSIGHT_KINDS.includes(i.kind as InsightKind))
    .map((i) => ({
      id: str(i.id),
      kind: i.kind as InsightKind,
      text: str(i.text),
      sources: strList(i.sources),
      origin: i.origin === "manual" ? ("manual" as const) : ("llm" as const),
      createdAt: str(i.createdAt, EPOCH),
      updatedAt: str(i.updatedAt, EPOCH),
    }));

  const p = asRecord(raw.plan);
  persona.plan = {
    topics: strList(p.topics),
    postsPerWeek: typeof p.postsPerWeek === "number" ? p.postsPerWeek : 2,
    tone: str(p.tone),
    audience: str(p.audience),
    language: str(p.language, "es") || "es",
    updatedAt: str(p.updatedAt, EPOCH),
  };

  const cv = asRecord(raw.cv);
  persona.cv =
    typeof cv.text === "string" && cv.text !== ""
      ? { text: cv.text, filename: str(cv.filename, "cv"), importedAt: str(cv.importedAt, EPOCH) }
      : null;

  const syn = asRecord(raw.synthesis);
  persona.synthesis = typeof syn.at === "string" ? { at: syn.at, model: str(syn.model) } : null;
  persona.updatedAt = str(raw.updatedAt, EPOCH);
  return persona;
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

function clip(value: string, limit: number): string {
  const clean = value.trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

function cleanHandle(value: string): string {
  return value
    .trim()
    .replace(/^@/, "")
    .replace(/^https?:\/\/(www\.)?(github\.com|dev\.to)\//i, "")
    .replace(/\/.*$/, "")
    .slice(0, 100);
}

export function sameText(a: string, b: string): boolean {
  const norm = (v: string) =>
    v
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  return norm(a) === norm(b);
}

/** Etiqueta legible de una fuente, para la UI y los prompts. */
export function sourceLabel(persona: Persona, sourceId: string): string {
  if (sourceId === "cv") return persona.cv ? `CV (${persona.cv.filename})` : "CV";
  if (sourceId === "manual") return "Escrito por ti";
  const finding = persona.findings.find((f) => f.id === sourceId);
  return finding ? `${finding.source}: ${finding.title}` : sourceId;
}

/**
 * Resumen compacto del perfil para que el agente (o el LLM al redactar
 * borradores) escriba con la voz de la persona. Solo incluye lo que el humano
 * no borró.
 */
export function personaBrief(persona: Persona): string {
  const byKind = (kind: InsightKind) => persona.insights.filter((i) => i.kind === kind).map((i) => i.text);
  const lines: string[] = [];
  const add = (label: string, items: string[], join = "; ") => {
    if (items.length > 0) lines.push(`${label}: ${items.join(join)}`);
  };
  add("Titular", byKind("headline"));
  add("Resumen", byKind("summary"), " ");
  add("Experiencia", byKind("experience"));
  add("Formación", byKind("education"));
  add("Habilidades", byKind("skill"), ", ");
  add("Logros", byKind("achievement"));
  add("Temas", byKind("topic"), ", ");
  add("Intereses", byKind("interest"), ", ");
  add("Tono", byKind("tone"), " ");
  const plan = persona.plan;
  if (plan.topics.length > 0) lines.push(`Temas del plan editorial: ${plan.topics.join(", ")}`);
  if (plan.tone) lines.push(`Tono deseado: ${plan.tone}`);
  if (plan.audience) lines.push(`Audiencia: ${plan.audience}`);
  lines.push(`Idioma: ${plan.language || "es"}. Frecuencia: ${plan.postsPerWeek} publicaciones por semana.`);
  return lines.join("\n");
}

class FilePersonaStore implements PersonaStore {
  private readonly filePath: string;

  constructor(storageDir: string) {
    this.filePath = path.join(storageDir, "persona.json");
  }

  async get(): Promise<Persona> {
    return normalizePersona(await readJsonFile<unknown>(this.filePath, {}));
  }

  private async mutate(fn: (persona: Persona, now: string) => void, now = new Date()): Promise<Persona> {
    return withFileLock(this.filePath, async () => {
      const persona = normalizePersona(await readJsonFile<unknown>(this.filePath, {}));
      const at = now.toISOString();
      fn(persona, at);
      persona.updatedAt = at;
      await writeJsonFile(this.filePath, persona);
      return persona;
    });
  }

  setSources(patch: SourcesPatch, now = new Date()): Promise<Persona> {
    return this.mutate((persona, at) => {
      const s = persona.sources;
      if (patch.consent !== undefined) {
        if (patch.consent && !s.consent) s.consentAt = at;
        if (!patch.consent) s.consentAt = null;
        s.consent = patch.consent;
      }
      if (patch.github !== undefined) s.github = cleanHandle(patch.github);
      if (patch.devto !== undefined) s.devto = cleanHandle(patch.devto);
      if (patch.wikipedia !== undefined) s.wikipedia = patch.wikipedia.trim().slice(0, 200);
      if (patch.urls !== undefined) {
        const seen = new Set<string>();
        s.urls = patch.urls
          .map((u) => u.trim())
          .filter((u) => u !== "" && !seen.has(u.toLowerCase()) && seen.add(u.toLowerCase()))
          .slice(0, PERSONA_LIMITS.urls);
      }
      s.updatedAt = at;
    }, now);
  }

  replaceFindings(sources: FindingSource[], findings: Omit<Finding, "id">[], now = new Date()): Promise<Persona> {
    return this.mutate((persona) => {
      const removed = new Set(persona.findings.filter((f) => sources.includes(f.source)).map((f) => f.id));
      persona.findings = persona.findings.filter((f) => !removed.has(f.id));
      // Si un dato del perfil solo se apoyaba en un hallazgo que ya no existe, pierde esa fuente.
      for (const insight of persona.insights) {
        insight.sources = insight.sources.filter((s) => !removed.has(s));
      }
      for (const finding of findings) {
        if (persona.findings.length >= PERSONA_LIMITS.findings) break;
        persona.findings.push({
          id: newId("f"),
          source: finding.source,
          url: finding.url.slice(0, 1_000),
          title: clip(finding.title, PERSONA_LIMITS.findingTitle),
          text: clip(finding.text, PERSONA_LIMITS.findingText),
          fetchedAt: finding.fetchedAt,
        });
      }
    }, now);
  }

  addFinding(finding: Omit<Finding, "id" | "fetchedAt">, now = new Date()): Promise<Persona> {
    return this.mutate((persona, at) => {
      if (persona.findings.length >= PERSONA_LIMITS.findings) {
        throw new ValidationError(`Too many findings (max ${PERSONA_LIMITS.findings}). Delete some first.`);
      }
      persona.findings.push({
        id: newId("f"),
        source: finding.source,
        url: finding.url.slice(0, 1_000),
        title: clip(finding.title, PERSONA_LIMITS.findingTitle),
        text: clip(finding.text, PERSONA_LIMITS.findingText),
        fetchedAt: at,
      });
    }, now);
  }

  removeFinding(id: string): Promise<Persona> {
    return this.mutate((persona) => {
      if (!persona.findings.some((f) => f.id === id)) throw new PersonaNotFoundError("Finding", id);
      persona.findings = persona.findings.filter((f) => f.id !== id);
      for (const insight of persona.insights) insight.sources = insight.sources.filter((s) => s !== id);
    });
  }

  setCv(cv: { text: string; filename: string }, now = new Date()): Promise<Persona> {
    return this.mutate((persona, at) => {
      persona.cv = { text: cv.text.slice(0, PERSONA_LIMITS.cvText), filename: cv.filename, importedAt: at };
    }, now);
  }

  clearCv(): Promise<Persona> {
    return this.mutate((persona) => {
      persona.cv = null;
      for (const insight of persona.insights) insight.sources = insight.sources.filter((s) => s !== "cv");
    });
  }

  applySynthesis(insights: InsightInput[], meta: { model: string }, now = new Date()): Promise<Persona> {
    return this.mutate((persona, at) => {
      const kept = persona.insights.filter((i) => i.origin === "manual");
      const next: Insight[] = [...kept];
      for (const input of insights) {
        if (next.length >= PERSONA_LIMITS.insights) break;
        const text = clip(input.text, PERSONA_LIMITS.insightText);
        if (text === "") continue;
        // No duplicar lo que el humano ya escribió o corrigió.
        if (next.some((i) => i.kind === input.kind && sameText(i.text, text))) continue;
        next.push({
          id: newId("i"),
          kind: input.kind,
          text,
          sources: [...new Set(input.sources)],
          origin: "llm",
          createdAt: at,
          updatedAt: at,
        });
      }
      persona.insights = next;
      persona.synthesis = { at, model: meta.model };
    }, now);
  }

  addInsight(input: { kind: InsightKind; text: string }, now = new Date()): Promise<Persona> {
    return this.mutate((persona, at) => {
      const text = input.text.trim();
      if (text === "") throw new ValidationError("Insight text is empty");
      if (text.length > PERSONA_LIMITS.insightText) throw new ValidationError(`Insight is too long (max ${PERSONA_LIMITS.insightText})`);
      if (persona.insights.length >= PERSONA_LIMITS.insights) throw new ValidationError("Too many profile items");
      persona.insights.push({
        id: newId("i"),
        kind: input.kind,
        text,
        sources: ["manual"],
        origin: "manual",
        createdAt: at,
        updatedAt: at,
      });
    }, now);
  }

  updateInsight(id: string, text: string, now = new Date()): Promise<Persona> {
    return this.mutate((persona, at) => {
      const insight = persona.insights.find((i) => i.id === id);
      if (!insight) throw new PersonaNotFoundError("Insight", id);
      const clean = text.trim();
      if (clean === "") throw new ValidationError("Insight text is empty");
      if (clean.length > PERSONA_LIMITS.insightText) throw new ValidationError(`Insight is too long (max ${PERSONA_LIMITS.insightText})`);
      insight.text = clean;
      insight.origin = "manual";
      insight.updatedAt = at;
    }, now);
  }

  removeInsight(id: string): Promise<Persona> {
    return this.mutate((persona) => {
      if (!persona.insights.some((i) => i.id === id)) throw new PersonaNotFoundError("Insight", id);
      persona.insights = persona.insights.filter((i) => i.id !== id);
    });
  }

  setPlan(patch: PlanPatch, now = new Date()): Promise<Persona> {
    return this.mutate((persona, at) => {
      const plan = persona.plan;
      if (patch.topics !== undefined) {
        const seen = new Set<string>();
        plan.topics = patch.topics
          .map((t) => t.trim().slice(0, PERSONA_LIMITS.topic))
          .filter((t) => t !== "" && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()))
          .slice(0, PERSONA_LIMITS.topics);
      }
      if (patch.postsPerWeek !== undefined) {
        plan.postsPerWeek = Math.min(14, Math.max(0, Math.round(patch.postsPerWeek)));
      }
      if (patch.tone !== undefined) plan.tone = patch.tone.trim().slice(0, 500);
      if (patch.audience !== undefined) plan.audience = patch.audience.trim().slice(0, 500);
      if (patch.language !== undefined) plan.language = patch.language.trim().slice(0, 20) || "es";
      plan.updatedAt = at;
    }, now);
  }
}

export function createPersonaStore(storageDir?: string): PersonaStore {
  return new FilePersonaStore(storageDir ?? loadConfig().storageDir);
}
