import { ApiError, type FindingSource, type InsightKind, type Persona } from "../api";
import type { ToastFn } from "../ui";

export const KIND_LABEL: Record<InsightKind, string> = {
  summary: "Resumen",
  headline: "Titulares posibles",
  experience: "Experiencia",
  education: "Formación",
  skill: "Habilidades",
  achievement: "Logros",
  topic: "Temas sobre los que puedes publicar",
  interest: "Intereses",
  tone: "Tono y voz",
};

export const KIND_ORDER: InsightKind[] = ["summary", "headline", "experience", "education", "achievement", "skill", "topic", "interest", "tone"];
/** Tipos que se muestran como etiquetas cortas en vez de párrafos. */
export const CHIP_KINDS = new Set<InsightKind>(["skill", "topic", "interest"]);

export const SOURCE_LABEL: Record<FindingSource, string> = {
  github: "GitHub",
  devto: "dev.to",
  website: "Sitio web",
  wikipedia: "Wikipedia",
  manual: "Nota tuya",
};

export const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
export const when = (iso: string) => new Date(iso).toLocaleString();

export type Props = { toast: ToastFn; persona: Persona; setPersona: (p: Persona) => void };

/** Etiqueta de una fuente de un dato, para mostrar de dónde salió. */
export function sourceName(persona: Persona, id: string): { label: string; url?: string } {
  if (id === "cv") return { label: persona.cv ? `CV · ${persona.cv.filename}` : "CV (ya borrado)" };
  if (id === "manual") return { label: "Escrito por ti" };
  const f = persona.findings.find((x) => x.id === id);
  return f ? { label: `${SOURCE_LABEL[f.source]} · ${f.title}`, ...(f.url ? { url: f.url } : {}) } : { label: "Fuente borrada" };
}
