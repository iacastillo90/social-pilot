import type { ActionService, Logger, PendingAction } from "@social-pilot/core";

export type DeliveryCheckDeps = {
  service: Pick<ActionService, "checkDeliveries">;
  /** Deja un aviso; con la misma clave no se repite. */
  notify: (title: string, key: string) => Promise<unknown>;
  logger: Logger;
};

const EXCERPT_MAX = 80;

/** Principio del texto publicado, para saber de cuál se habla. Por caracteres completos. */
function excerpt(action: PendingAction): string {
  const text = String((action.payload as { text?: unknown }).text ?? "").replace(/\s+/g, " ").trim();
  const chars = [...text];
  return chars.length > EXCERPT_MAX ? `${chars.slice(0, EXCERPT_MAX - 1).join("").trimEnd()}…` : text;
}

/**
 * Una vuelta del ciclo periódico: pregunta en qué quedaron los videos que TikTok
 * seguía procesando y avisa en el panel y la voz si no se publicaron.
 */
export function createDeliveryCheck(deps: DeliveryCheckDeps): () => Promise<void> {
  return async () => {
    const { settled, errors } = await deps.service.checkDeliveries();
    for (const { id, error } of errors) deps.logger.warn("delivery check failed", { actionId: id, error });
    for (const action of settled) {
      deps.logger.info("delivery settled", { actionId: action.id, state: action.delivery?.state });
      if (action.delivery?.state === "rejected") {
        await deps.notify(`TikTok no publicó el video "${excerpt(action)}": ${action.error ?? "no dio el motivo"}.`, `delivery:${action.id}`);
      } else if (action.delivery?.state === "unknown") {
        await deps.notify(`TikTok no confirmó si publicó el video "${excerpt(action)}". Revísalo en la app.`, `delivery:${action.id}`);
      }
    }
  };
}
