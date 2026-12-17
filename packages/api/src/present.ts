import { FINDING_SOURCES, networkOf, type PendingAction, type Persona } from "@social-pilot/core";

function effectiveStatus(action: PendingAction, now: Date): PendingAction["status"] {
  if ((action.status === "pending" || action.status === "approved") && new Date(action.expiresAt) < now) {
    return "expired";
  }
  return action.status;
}

/**
 * La acción como la ve el dashboard: estado efectivo (vencida) y red de destino.
 * Una llamada a un conector no tiene red: su `network` es null.
 */
export function presentAction(action: PendingAction, now = new Date()) {
  return { ...action, status: effectiveStatus(action, now), network: action.type === "connector_call" ? null : networkOf(action) };
}

/** El perfil formal tal como lo ve el dashboard: sin el texto completo del CV. */
export function presentPersona(persona: Persona) {
  const { cv, ...rest } = persona;
  return {
    ...rest,
    cv: cv ? { filename: cv.filename, importedAt: cv.importedAt, chars: cv.text.length } : null,
    findingSources: FINDING_SOURCES,
  };
}
