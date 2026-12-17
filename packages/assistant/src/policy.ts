import type { ToolInfo } from "./tools.js";

/**
 * Qué puede hacer el asistente con cada herramienta:
 * - `allow`: la ejecuta. Las herramientas con efecto del MCP no publican nada:
 *   crean una acción pendiente que un humano aprueba en la cola.
 * - `confirm`: no la ejecuta hasta que el usuario dice "sí" en la conversación.
 *   Lo decide el código, no el modelo: el modelo no se puede autoconfirmar.
 * - `deny`: el modelo ni siquiera la ve.
 */
export type ToolDecision = "allow" | "confirm" | "deny";

export type ToolPolicy = {
  decide(tool: Pick<ToolInfo, "name" | "annotations">): ToolDecision;
};

/** Defaults del proyecto. Ajustes podrá sobrescribirlos por herramienta. */
export const DEFAULT_TOOL_DECISIONS: Readonly<Record<string, ToolDecision>> = {
  // Publica lo que un humano ya aprobó: igual pide un "sí" en la conversación.
  linkedin_execute_approved: "confirm",
};

export function createToolPolicy(overrides: Readonly<Record<string, ToolDecision>> = {}): ToolPolicy {
  const table = { ...DEFAULT_TOOL_DECISIONS, ...overrides };
  return {
    decide(tool) {
      const explicit = table[tool.name];
      if (explicit) return explicit;
      if (tool.annotations?.destructiveHint === true && tool.annotations.readOnlyHint !== true) return "confirm";
      return "allow";
    },
  };
}

/**
 * Confianza de una herramienta según sus anotaciones MCP. Como dice el estándar,
 * una herramienta sin `openWorldHint: false` toca el mundo exterior: su resultado
 * se trata como no confiable. Solo `readOnlyHint: true` cuenta como lectura.
 */
export function toolTrust(tool: Pick<ToolInfo, "annotations">): { untrustedOutput: boolean; readOnly: boolean } {
  return { untrustedOutput: tool.annotations?.openWorldHint !== false, readOnly: tool.annotations?.readOnlyHint === true };
}

/** Aplica las decisiones de Ajustes sobre una política (lo que no se fijó sigue igual). */
export function withOverrides(base: ToolPolicy, overrides: Readonly<Record<string, ToolDecision>>): ToolPolicy {
  return {
    decide(tool) {
      return overrides[tool.name] ?? base.decide(tool);
    },
  };
}

const YES_WORDS = new Set(["si", "dale", "confirmo", "confirmado", "confirmar", "ok", "okey", "okay", "yes", "adelante", "hacelo", "claro", "listo", "perfecto"]);
const NO_WORDS = new Set(["no", "cancela", "cancelalo", "cancelar", "cancelado", "deja", "dejalo", "nope", "mejor"]);
const FILLER = new Set(["de", "una", "por", "favor", "porfa", "nomas", "si", "ya", "lo", "eso", "esta", "bien", "que"]);

/**
 * Lee una respuesta corta a "¿confirmás?". Solo cuenta si toda la frase es una
 * afirmación o una negación ("sí", "dale, de una", "no, cancelá"); cualquier
 * otra cosa es un pedido nuevo y la confirmación pendiente se descarta.
 */
export function readConfirmation(text: string): "approve" | "reject" | null {
  const words = text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0 || words.length > 6) return null;
  if (words.some((word) => NO_WORDS.has(word))) {
    return words.every((word) => NO_WORDS.has(word) || FILLER.has(word)) ? "reject" : null;
  }
  if (words.some((word) => YES_WORDS.has(word))) {
    return words.every((word) => YES_WORDS.has(word) || FILLER.has(word)) ? "approve" : null;
  }
  return null;
}
