import type { ActionService, ApprovalsStore, Logger, PendingAction } from "@social-pilot/core";

export type ApprovalExecutor = {
  /** Ejecuta (o espera, si ya empezó) una acción aprobada para ejecutar y devuelve cómo quedó. */
  settle(id: string): Promise<PendingAction>;
  /** Una vuelta: ejecuta todo lo pedido, de este proceso o de otro (la voz). */
  run(): Promise<void>;
  /** Mira la cola y da una vuelta en cuanto cambia. */
  start(): void;
  /** Deja de tomar pedidos y espera los que están en curso. */
  stop(): Promise<void>;
};

/**
 * Ejecuta lo que la persona aprobó "y ejecutar". Corre solo en la API, que tiene los
 * publicadores y los conectores: la voz registra el pedido en la cola y este
 * ejecutor lo ve en menos de un segundo. La reserva persistente del almacén
 * garantiza que cada acción salga como máximo una vez.
 */
export function createApprovalExecutor(deps: {
  service: Pick<ActionService, "executeRequested" | "listExecuteRequests">;
  approvalsStore: Pick<ApprovalsStore, "watch">;
  logger: Logger;
}): ApprovalExecutor {
  const inFlight = new Map<string, Promise<PendingAction>>();
  let unwatch: (() => void) | undefined;
  let stopped = false;

  function settle(id: string): Promise<PendingAction> {
    const current = inFlight.get(id);
    if (current) return current;
    if (stopped) return Promise.reject(new Error("El servidor se está apagando"));
    const work = deps.service
      .executeRequested(id)
      .then((action) => {
        if (action.status === "executed") deps.logger.info("approved action executed", { actionId: id });
        else deps.logger.error("approved action not executed", { actionId: id, status: action.status, uncertain: action.uncertain ?? false, error: action.error });
        return action;
      })
      .finally(() => inFlight.delete(id));
    inFlight.set(id, work);
    return work;
  }

  async function run(): Promise<void> {
    if (stopped) return;
    const requested = await deps.service.listExecuteRequests();
    // Cada una por su lado: una red lenta no frena a las demás.
    await Promise.allSettled(requested.map((a) => settle(a.id)));
  }

  const wake = () => {
    run().catch((error: unknown) => deps.logger.error("approval executor failed", { error }));
  };

  return {
    settle,
    run,
    start() {
      unwatch ??= deps.approvalsStore.watch(wake);
      wake();
    },
    async stop() {
      stopped = true;
      unwatch?.();
      unwatch = undefined;
      await Promise.allSettled(inFlight.values());
    },
  };
}
