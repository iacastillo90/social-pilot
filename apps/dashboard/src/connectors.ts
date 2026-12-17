import type { ConnectorDecision, ConnectorStatus } from "./api";

/** Cómo se lee cada permiso de una herramienta de un conector. */
export const CONNECTOR_DECISION_LABEL: Record<ConnectorDecision, string> = {
  allow: "La usa sola",
  approve: "Pasa por tu aprobación",
  deny: "No la usa",
};

export const CONNECTOR_STATE_LABEL: Record<ConnectorStatus["state"], string> = {
  ok: "Conectado",
  error: "No responde",
  off: "Apagado",
};

/**
 * Id del conector a partir del nombre: minúsculas, números y guiones, empieza
 * con letra, hasta 24 caracteres. Es el prefijo de sus herramientas en el chat.
 */
export function connectorIdFrom(name: string): string {
  const slug = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  return slug.length >= 2 ? slug : "";
}

/** Solo lo que cambió respecto de lo guardado, para no reescribir decisiones iguales. */
export function changedDecisions(
  tools: ConnectorStatus["tools"],
  chosen: Record<string, ConnectorDecision>,
): Record<string, ConnectorDecision> {
  return Object.fromEntries(tools.filter((t) => chosen[t.name] && chosen[t.name] !== t.decision).map((t) => [t.name, chosen[t.name]!]));
}
