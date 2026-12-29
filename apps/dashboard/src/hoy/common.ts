import type { Action, Draft, WhatsAppDraft } from "../api";

export const UNDO_MS = 5000;
export const PREVIEW_CHARS = 210; // LinkedIn corta el texto en "…ver más" cerca de aquí.

export const SECTION_LABEL: Record<string, string> = { headline: "Titular", about: "Acerca de", experience: "Experiencia" };
export const TONE_LABEL: Record<string, string> = { warm: "Cálido", direct: "Directo", neutral: "Neutral" };
export const REJECT_REASONS = ["Muy largo", "No es mi tono", "Tema equivocado", "Tiene errores"];

export type Filter = "todo" | "posts" | "connectors" | "replies" | "profile";
export type Decision = "approve" | "reject" | "publish" | "schedule";

export type Item =
  | { key: string; kind: "post"; at: string; action: Action }
  | { key: string; kind: "connector"; at: string; action: Action }
  | { key: string; kind: "reply"; at: string; draft: Extract<Draft, { kind: "message_reply" }> }
  | { key: string; kind: "whatsapp"; at: string; draft: WhatsAppDraft }
  | { key: string; kind: "profile"; at: string; draft: Extract<Draft, { kind: "profile_update" }> };

export function greeting(): string {
  const hr = new Date().getHours();
  return hr < 12 ? "Buenos días" : hr < 20 ? "Buenas tardes" : "Buenas noches";
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Iniciales para el avatar de la vista previa. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] ?? "T").toUpperCase() + (parts[1]?.[0] ?? "").toUpperCase();
}
