import { z } from "zod";

import {
  INSIGHT_KINDS,
  personaBrief,
  QuotaExceededError,
  type ActionService,
  type ApprovalsStore,
  type InsightInput,
  type InsightKind,
  type PendingAction,
  type Persona,
  type PersonaStore,
  type Profile,
  type QuotaStore,
} from "@social-pilot/core";

import { LlmError, parseJsonFromText, type LlmClient } from "./llm.js";

/** Cuántos elementos de cada tipo acepta el perfil formal. */
const KIND_LIMITS: Record<InsightKind, number> = {
  summary: 1,
  headline: 3,
  experience: 12,
  education: 6,
  skill: 30,
  achievement: 10,
  topic: 12,
  interest: 12,
  tone: 1,
};

const CV_PROMPT_CHARS = 15_000;
const FINDING_PROMPT_CHARS = 1_500;

const SYNTHESIS_SYSTEM = `Eres un asistente que arma el perfil profesional formal de una persona para que luego escriba publicaciones de LinkedIn con su voz.
Reglas:
- Usa SOLO la información de las fuentes que se te entregan. No inventes cargos, fechas, empresas, cifras ni logros.
- Cada elemento debe citar en "sources" los identificadores de las fuentes que lo respaldan ("cv" o los ids de hallazgos como "f_ab12"). Si algo no tiene respaldo, no lo incluyas.
- No incluyas correo, teléfono, dirección ni otros datos de contacto privados.
- Escribe en el idioma indicado, en tono profesional y concreto.
Responde solo con JSON, sin texto adicional, con esta forma:
{"items":[{"kind":"summary|headline|experience|education|skill|achievement|topic|interest|tone","text":"...","sources":["cv"]}]}
Guía por tipo:
- summary: un párrafo de 3 a 5 líneas en primera persona.
- headline: hasta 3 opciones de titular de LinkedIn (máx. 220 caracteres).
- experience: un elemento por cargo: "Cargo · Empresa (años): logro o foco principal".
- education: un elemento por título o certificación.
- skill: una habilidad por elemento.
- achievement: logros concretos con su contexto.
- topic: temas sobre los que la persona puede publicar con autoridad.
- interest: intereses profesionales o personales públicos.
- tone: una descripción breve de cómo escribe o debería sonar (según sus textos públicos).`;

const DRAFTS_SYSTEM = `Eres el asistente de redacción de una persona en LinkedIn. Escribes borradores que ella revisará y aprobará antes de publicar.
Reglas:
- Escribe en primera persona, con la voz y el tono del perfil. Nada de clichés ni promesas vacías.
- Apóyate solo en hechos del perfil. No inventes cifras, clientes, cargos ni anécdotas.
- Cada publicación entre 400 y 1300 caracteres, con un gancho en la primera línea, párrafos cortos y como máximo 3 hashtags al final.
- Si hay publicaciones recientes, no repitas sus ideas.
Responde solo con JSON, sin texto adicional: {"posts":[{"topic":"...","text":"..."}]}`;

const synthesisSchema = z.object({
  items: z
    .array(
      z.object({
        kind: z.string(),
        text: z.string(),
        sources: z.array(z.string()).optional(),
      }),
    )
    .max(200),
});

const draftsSchema = z.object({
  posts: z.array(z.object({ topic: z.string().optional(), text: z.string() })).max(10),
});

export class PersonaError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "PersonaError";
  }
}

/** Arma el texto de entrada del LLM con las fuentes numeradas por id. */
export function buildSynthesisPrompt(persona: Persona, profile?: Profile): string {
  const parts: string[] = [`Idioma de salida: ${persona.plan.language || "es"}.`];
  if (persona.cv) {
    parts.push(`### Fuente "cv" (CV: ${persona.cv.filename})\n${persona.cv.text.slice(0, CV_PROMPT_CHARS)}`);
  }
  for (const f of persona.findings) {
    parts.push(`### Fuente "${f.id}" (${f.source}: ${f.title}, ${f.url || "sin URL"})\n${f.text.slice(0, FINDING_PROMPT_CHARS)}`);
  }
  const manual = persona.insights.filter((i) => i.origin === "manual");
  if (manual.length > 0) {
    parts.push(
      `### Datos ya confirmados por la persona (respétalos, no los repitas ni los contradigas)\n${manual
        .map((i) => `- [${i.kind}] ${i.text}`)
        .join("\n")}`,
    );
  }
  if (profile) {
    const desired = profile.desired;
    const goals = [
      desired.headline ? `Titular deseado: ${desired.headline}` : "",
      desired.roles ? `Roles objetivo: ${desired.roles}` : "",
      desired.skills ? `Habilidades a destacar: ${desired.skills}` : "",
    ].filter(Boolean);
    if (goals.length > 0) parts.push(`### Metas de la persona (orientan el enfoque, no son hechos)\n${goals.join("\n")}`);
  }
  return parts.join("\n\n");
}

/**
 * Valida la respuesta del LLM: descarta tipos desconocidos, textos vacíos y
 * elementos sin una fuente real. Así el perfil no guarda datos inventados.
 */
export function validateSynthesis(raw: unknown, persona: Persona): InsightInput[] {
  const parsed = synthesisSchema.safeParse(raw);
  if (!parsed.success) throw new LlmError(502, "El asistente devolvió un perfil con formato inesperado.");
  const validSources = new Set<string>(persona.findings.map((f) => f.id));
  if (persona.cv) validSources.add("cv");
  const counts = new Map<InsightKind, number>();
  const out: InsightInput[] = [];
  for (const item of parsed.data.items) {
    if (!INSIGHT_KINDS.includes(item.kind as InsightKind)) continue;
    const kind = item.kind as InsightKind;
    const text = item.text.trim();
    if (text === "") continue;
    const sources = (item.sources ?? []).map((s) => s.trim()).filter((s) => validSources.has(s));
    if (sources.length === 0) continue;
    const used = counts.get(kind) ?? 0;
    if (used >= KIND_LIMITS[kind]) continue;
    counts.set(kind, used + 1);
    out.push({ kind, text, sources });
  }
  return out;
}

export type PersonaServiceDeps = {
  personaStore: PersonaStore;
  profileStore?: ProfileStore | undefined;
  llm: LlmClient;
  service: ActionService;
  approvalsStore: ApprovalsStore;
  quotaStore: QuotaStore;
};

type ProfileStore = { get(): Promise<Profile> };

export function createPersonaService(deps: PersonaServiceDeps) {
  async function synthesize(): Promise<{ persona: Persona; added: number; discarded: number }> {
    const persona = await deps.personaStore.get();
    if (!persona.cv && persona.findings.length === 0) {
      throw new PersonaError(400, "Sube tu CV o busca información pública antes de armar el perfil.");
    }
    const profile = await deps.profileStore?.get().catch(() => undefined);
    const response = await deps.llm.complete({
      system: SYNTHESIS_SYSTEM,
      prompt: buildSynthesisPrompt(persona, profile),
      maxTokens: 3_000,
      temperature: 0.2,
    });
    const raw = parseJsonFromText(response.text);
    const total = synthesisSchema.safeParse(raw).success ? (raw as { items: unknown[] }).items.length : 0;
    const items = validateSynthesis(raw, persona);
    if (items.length === 0) {
      throw new PersonaError(502, "El asistente no devolvió datos respaldados por tus fuentes. Prueba de nuevo o con otro modelo.");
    }
    const updated = await deps.personaStore.applySynthesis(items, { model: response.model });
    return { persona: updated, added: items.length, discarded: Math.max(0, total - items.length) };
  }

  /**
   * Pide al LLM borradores según el plan editorial y los deja en la cola de
   * aprobación (pending). Respeta el cupo diario: nunca crea más de lo que queda.
   */
  async function generateDrafts(input: { count: number; topic?: string | undefined }): Promise<{
    created: PendingAction[];
    errors: string[];
  }> {
    const persona = await deps.personaStore.get();
    if (persona.insights.length === 0 && !persona.cv) {
      throw new PersonaError(400, "Arma primero tu perfil formal: sin él los borradores no tendrían tu voz.");
    }
    const quota = await deps.quotaStore.status();
    const remaining = quota.remaining.publish_post ?? 0;
    if (remaining <= 0) throw new QuotaExceededError("publish_post");
    const count = Math.max(1, Math.min(input.count, remaining, 5));

    const topics = input.topic ? [input.topic] : persona.plan.topics.length > 0 ? persona.plan.topics : persona.insights.filter((i) => i.kind === "topic").map((i) => i.text);
    const recent = (await deps.approvalsStore.list())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .filter((a) => a.type === "publish_post")
      .slice(0, 8)
      .map((a) => (a.payload as { text?: unknown }).text)
      .filter((t): t is string => typeof t === "string")
      .map((t) => `- ${t.slice(0, 200).replace(/\s+/g, " ")}`);

    const prompt = [
      `Perfil de la persona:\n${personaBrief(persona)}`,
      topics.length > 0 ? `Temas para elegir: ${topics.join(", ")}` : "Elige temas a partir del perfil.",
      recent.length > 0 ? `Publicaciones recientes (no repetir):\n${recent.join("\n")}` : "",
      `Escribe ${count} borrador(es) distintos${input.topic ? ` sobre "${input.topic}"` : ", cada uno sobre un tema diferente"}.`,
    ]
      .filter(Boolean)
      .join("\n\n");

    const response = await deps.llm.complete({ system: DRAFTS_SYSTEM, prompt, maxTokens: 2_500, temperature: 0.7 });
    const parsed = draftsSchema.safeParse(parseJsonFromText(response.text));
    if (!parsed.success) throw new LlmError(502, "El asistente devolvió borradores con formato inesperado.");

    const created: PendingAction[] = [];
    const errors: string[] = [];
    for (const post of parsed.data.posts.slice(0, count)) {
      const text = post.text.trim();
      if (text === "" || text.length > 3000) {
        errors.push(`Se descartó un borrador${post.topic ? ` sobre "${post.topic}"` : ""}: largo inválido.`);
        continue;
      }
      try {
        created.push(await deps.service.draftPost({ text, visibility: "PUBLIC" }));
      } catch (error) {
        if (error instanceof QuotaExceededError) {
          errors.push("Se alcanzó el cupo diario de publicaciones.");
          break;
        }
        throw error;
      }
    }
    return { created, errors };
  }

  return { synthesize, generateDrafts };
}
