import crypto from "node:crypto";
import path from "node:path";

import { loadConfig } from "../config/index.js";
import { ActionNotFoundError, ActionStateError } from "../errors.js";
import { computePayloadHash, readJsonFile, watchDataFile, withFileLock, writeJsonFile } from "../storage/index.js";
import type { ActionType, PendingActionStatus } from "../types.js";

/** Dónde aprobó la persona, para informarle ahí mismo cómo terminó. */
export type DecisionOrigin = {
  channel: "dashboard" | "telegram" | "voice";
  /** Chat de Telegram o id del dispositivo de voz. */
  ref?: string;
};

/**
 * Tipos que se ejecutan al aprobarlos. Los mensajes de WhatsApp quedan afuera a
 * propósito: aprobarlos no los envía, se envían desde el panel o a su hora.
 */
export function runsOnApproval(action: { type: ActionType }): boolean {
  return action.type === "publish_post" || action.type === "connector_call";
}

/**
 * Qué pasó después de que la red aceptó el envío, en las que procesan aparte (TikTok):
 * sigue procesando, lo publicó, lo rechazó o nunca lo confirmó.
 */
export type DeliveryState = "processing" | "published" | "rejected" | "unknown";

export type PendingAction = {
  id: string;
  type: ActionType;
  payload: unknown;
  payloadHash: string;
  status: PendingActionStatus;
  createdAt: string;
  expiresAt: string;
  approvedAt?: string;
  approvedBy?: string;
  rejectedAt?: string;
  rejectedBy?: string;
  /** Motivo opcional que el humano eligió al rechazar (para enseñar al asistente). */
  rejectionReason?: string;
  editedAt?: string;
  editedBy?: string;
  /** Hora en que el humano pidió publicarla. La ejecuta el programador de la API. */
  scheduledFor?: string;
  /** Cuándo empezó a publicarse. Sirve para detectar una publicación interrumpida. */
  executingSince?: string;
  /** Proceso que la ejecuta: al reiniciarse sabe que esas quedaron a medias. */
  executingBy?: string;
  /**
   * La persona pidió aprobar y ejecutar. Sin este dato (las aprobadas antes de que
   * existiera, o solo aprobadas) nada la ejecuta por su cuenta.
   */
  executeRequestedAt?: string;
  requestedFrom?: DecisionOrigin;
  /** Cuándo se le contó el resultado a la persona en `requestedFrom`. */
  outcomeReportedAt?: string;
  executedAt?: string;
  result?: unknown;
  /** Solo en redes que procesan el envío aparte; sin este dato, lo ejecutado está publicado. */
  delivery?: { state: DeliveryState; checkedAt?: string };
  error?: string;
  /** Falló sin saber si llegó a salir. Hay que revisar antes de pedirla de nuevo. */
  uncertain?: boolean;
};

export type CreatePendingActionInput = {
  type: ActionType;
  payload: unknown;
};

export type DecisionOptions = {
  /** Quién decide (usuario del sistema, "dashboard", etc.). */
  by?: string;
  /**
   * Hash que el humano vio al decidir. Si se entrega y no coincide con el de la
   * acción, la decisión se rechaza: el payload cambió después de mostrarse.
   */
  expectedHash?: string;
  /** Solo para reject: por qué no sirvió. */
  reason?: string;
  /**
   * Solo para approve: publicar en esta fecha (ISO). La vigencia se extiende hasta
   * una hora después, porque el humano eligió esa hora de forma explícita.
   */
  scheduledFor?: string;
  /**
   * Solo para approve: ejecutarla ya, y desde dónde lo pidió la persona. Se ignora
   * si lleva hora programada o si su tipo no se ejecuta al aprobar (`runsOnApproval`).
   */
  execute?: DecisionOrigin;
};

/** Margen después de la hora programada para que el programador alcance a publicar. */
export const SCHEDULE_GRACE_MS = 60 * 60 * 1000;

export type EditOptions = {
  by?: string;
  /** Hash del texto que el humano tenía en pantalla al editar. */
  expectedHash?: string;
};

export interface ApprovalsStore {
  create(input: CreatePendingActionInput): Promise<PendingAction>;
  get(id: string): Promise<PendingAction | null>;
  list(status?: PendingActionStatus): Promise<PendingAction[]>;
  approve(id: string, options?: DecisionOptions): Promise<PendingAction>;
  reject(id: string, options?: DecisionOptions): Promise<PendingAction>;
  /**
   * Reemplaza el payload de una acción pendiente con el texto que corrigió el
   * humano. Recalcula el hash: la acción sigue pendiente y hay que aprobarla de
   * nuevo con el hash nuevo. No aprueba nada.
   */
  edit(id: string, payload: unknown, options?: EditOptions): Promise<PendingAction>;
  /** Quita la hora programada de una acción aprobada; sigue aprobada para publicarla a mano. */
  unschedule(id: string): Promise<PendingAction>;
  /**
   * Reserva una acción aprobada para ejecutarla: verifica estado, vigencia e
   * integridad del hash y la pasa a "executing" de forma persistente, de modo que
   * ningún otro proceso pueda ejecutarla en paralelo.
   */
  claimForExecution(id: string, owner?: string): Promise<PendingAction>;
  /** Cierra una acción "executing" como ejecutada con el resultado real. */
  completeExecution(id: string, result: unknown, options?: { processing?: boolean }): Promise<PendingAction>;
  /**
   * Anota lo que contestó la red sobre un envío que seguía procesando. Un rechazo
   * deja la acción como fallida, con el motivo.
   */
  recordDelivery(id: string, state: DeliveryState, reason?: string): Promise<PendingAction>;
  /** Cierra una acción "executing" como fallida con el error visible. */
  failExecution(id: string, error: string, options?: { uncertain?: boolean }): Promise<PendingAction>;
  /**
   * Retira el pedido de ejecutar una acción que no llegó a empezar y deja el
   * motivo. Sigue aprobada: la persona puede ejecutarla desde el panel.
   */
  dropExecutionRequest(id: string, error: string): Promise<PendingAction>;
  /** Anota que ya se le contó el resultado a la persona. */
  markOutcomeReported(id: string): Promise<PendingAction>;
  /** Avisa cuando la cola cambia, también si la cambió otro proceso. */
  watch(onChange: () => void): () => void;
  /** Atajo: reserva y marca ejecutada sin resultado (compatibilidad). */
  markExecuted(id: string): Promise<PendingAction>;
  /**
   * Cierra como fallidas las acciones que siguen "executing" desde antes de
   * `olderThanMs`: el proceso que publicaba se cayó. No se reintentan solas porque
   * no se sabe si la red alcanzó a publicar; el humano revisa y decide. Con
   * `owner`, solo las que empezó ese proceso.
   */
  recoverInterrupted(olderThanMs: number, now?: Date, owner?: string): Promise<PendingAction[]>;
}

/** Texto que ve el humano en una publicación interrumpida. */
export const INTERRUPTED_ERROR =
  "La publicación se interrumpió porque el servidor se detuvo. Revisá la red antes de reintentar: puede que haya salido.";

/** Tras este tiempo en "executing" una acción se da por interrumpida. */
export const EXECUTING_TIMEOUT_MS = 15 * 60 * 1000;

function isExpired(action: PendingAction, now: Date): boolean {
  return new Date(action.expiresAt).getTime() < now.getTime();
}

class FileApprovalsStore implements ApprovalsStore {
  private readonly filePath: string;

  constructor(storageDir: string) {
    this.filePath = path.join(storageDir, "actions.json");
  }

  private async read(): Promise<PendingAction[]> {
    return readJsonFile<PendingAction[]>(this.filePath, []);
  }

  private async mutate(id: string, fn: (action: PendingAction, now: Date) => PendingAction): Promise<PendingAction> {
    return withFileLock(this.filePath, async () => {
      const actions = await this.read();
      const index = actions.findIndex((a) => a.id === id);
      const action = index >= 0 ? actions[index] : undefined;
      if (!action) {
        throw new ActionNotFoundError(id);
      }
      const updated = fn(action, new Date());
      actions[index] = updated;
      await writeJsonFile(this.filePath, actions);
      return updated;
    });
  }

  async create(input: CreatePendingActionInput): Promise<PendingAction> {
    const now = new Date();
    const config = loadConfig();
    const action: PendingAction = {
      id: crypto.randomUUID(),
      type: input.type,
      payload: input.payload,
      payloadHash: computePayloadHash(input.payload),
      status: "pending",
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + config.actionTtlMinutes * 60000).toISOString(),
    };

    await withFileLock(this.filePath, async () => {
      const actions = await this.read();
      actions.push(action);
      await writeJsonFile(this.filePath, actions);
    });

    return action;
  }

  async get(id: string): Promise<PendingAction | null> {
    const actions = await this.read();
    return actions.find((a) => a.id === id) ?? null;
  }

  async list(status?: PendingActionStatus): Promise<PendingAction[]> {
    const actions = await this.read();
    if (!status) {
      return actions;
    }
    const now = new Date();
    return actions.filter((a) => {
      if (status === "expired") {
        return a.status === "expired" || ((a.status === "pending" || a.status === "approved") && isExpired(a, now));
      }
      return a.status === status;
    });
  }

  private checkDecision(action: PendingAction, verb: string, now: Date, options: DecisionOptions): void {
    if (action.status !== "pending") {
      throw new ActionStateError(`Cannot ${verb} action: action is not in "pending" status`);
    }
    if (verb === "approve" && isExpired(action, now)) {
      throw new ActionStateError(`Cannot approve action: action has expired`);
    }
    if (options.expectedHash !== undefined && options.expectedHash !== action.payloadHash) {
      throw new ActionStateError(`Cannot ${verb} action: payload hash does not match what was reviewed`);
    }
  }

  async approve(id: string, options: DecisionOptions = {}): Promise<PendingAction> {
    return this.mutate(id, (action, now) => {
      this.checkDecision(action, "approve", now, options);
      if (computePayloadHash(action.payload) !== action.payloadHash) {
        throw new ActionStateError(`Cannot approve action: payload integrity check failed`);
      }
      let schedule: Partial<PendingAction> = {};
      if (options.scheduledFor !== undefined) {
        const at = new Date(options.scheduledFor);
        if (Number.isNaN(at.getTime()) || at.getTime() <= now.getTime()) {
          throw new ActionStateError(`Cannot approve action: scheduled time must be in the future`);
        }
        const until = new Date(Math.max(new Date(action.expiresAt).getTime(), at.getTime() + SCHEDULE_GRACE_MS));
        schedule = { scheduledFor: at.toISOString(), expiresAt: until.toISOString() };
      }
      const run = options.execute && options.scheduledFor === undefined && runsOnApproval(action);
      return {
        ...action,
        ...schedule,
        ...(run ? { executeRequestedAt: now.toISOString(), requestedFrom: options.execute } : {}),
        status: "approved",
        approvedAt: now.toISOString(),
        ...(options.by ? { approvedBy: options.by } : {}),
      };
    });
  }

  async reject(id: string, options: DecisionOptions = {}): Promise<PendingAction> {
    return this.mutate(id, (action, now) => {
      this.checkDecision(action, "reject", now, options);
      return {
        ...action,
        status: "rejected",
        rejectedAt: now.toISOString(),
        ...(options.by ? { rejectedBy: options.by } : {}),
        ...(options.reason ? { rejectionReason: options.reason } : {}),
      };
    });
  }

  async edit(id: string, payload: unknown, options: EditOptions = {}): Promise<PendingAction> {
    return this.mutate(id, (action, now) => {
      if (action.status !== "pending") {
        throw new ActionStateError(`Cannot edit action: action is not in "pending" status`);
      }
      if (isExpired(action, now)) {
        throw new ActionStateError(`Cannot edit action: action has expired`);
      }
      if (options.expectedHash !== undefined && options.expectedHash !== action.payloadHash) {
        throw new ActionStateError(`Cannot edit action: payload hash does not match what was reviewed`);
      }
      return {
        ...action,
        payload,
        payloadHash: computePayloadHash(payload),
        editedAt: now.toISOString(),
        ...(options.by ? { editedBy: options.by } : {}),
      };
    });
  }

  async unschedule(id: string): Promise<PendingAction> {
    return this.mutate(id, (action) => {
      if (action.status !== "approved" || !action.scheduledFor) {
        throw new ActionStateError(`Cannot unschedule action: action is not scheduled`);
      }
      const { scheduledFor: _removed, ...rest } = action;
      void _removed;
      return rest;
    });
  }

  async claimForExecution(id: string, owner?: string): Promise<PendingAction> {
    return this.mutate(id, (action, now) => {
      if (action.status !== "approved") {
        throw new ActionStateError(`Cannot execute action: action is in "${action.status}" status. Only "approved" actions can be executed.`);
      }
      if (isExpired(action, now)) {
        throw new ActionStateError(`Cannot execute action: action has expired`);
      }
      if (computePayloadHash(action.payload) !== action.payloadHash) {
        throw new ActionStateError(`Cannot execute action: payload hash does not match the approved hash`);
      }
      const { error: _previous, ...rest } = action;
      return { ...rest, status: "executing", executingSince: now.toISOString(), ...(owner ? { executingBy: owner } : {}) };
    });
  }

  async completeExecution(id: string, result: unknown, options: { processing?: boolean } = {}): Promise<PendingAction> {
    return this.mutate(id, (action, now) => {
      if (action.status !== "executing") {
        throw new ActionStateError(`Cannot complete action: action is in "${action.status}" status`);
      }
      const { executingSince: _started, executingBy: _owner, ...rest } = action;
      return { ...rest, status: "executed", executedAt: now.toISOString(), result, ...(options.processing ? { delivery: { state: "processing" } } : {}) };
    });
  }

  async recordDelivery(id: string, state: DeliveryState, reason?: string): Promise<PendingAction> {
    return this.mutate(id, (action, now) => {
      if (action.status !== "executed" || action.delivery?.state !== "processing") {
        throw new ActionStateError(`Cannot record delivery: action is not being processed by the network`);
      }
      const updated: PendingAction = { ...action, delivery: { state, checkedAt: now.toISOString() } };
      if (state !== "rejected") return updated;
      // En Telegram ya se contó que se había subido: se cuenta de nuevo. La voz lo dice por los avisos.
      if (action.requestedFrom?.channel === "telegram") delete updated.outcomeReportedAt;
      return { ...updated, status: "failed", ...(reason ? { error: reason } : {}) };
    });
  }

  async failExecution(id: string, error: string, options: { uncertain?: boolean } = {}): Promise<PendingAction> {
    return this.mutate(id, (action) => {
      if (action.status !== "executing") {
        throw new ActionStateError(`Cannot fail action: action is in "${action.status}" status`);
      }
      const { executingSince: _started, executingBy: _owner, ...rest } = action;
      return { ...rest, status: "failed", error, ...(options.uncertain ? { uncertain: true } : {}) };
    });
  }

  async dropExecutionRequest(id: string, error: string): Promise<PendingAction> {
    return this.mutate(id, (action) => {
      if (action.status !== "approved" || !action.executeRequestedAt) {
        throw new ActionStateError(`Cannot drop execution request: action is in "${action.status}" status`);
      }
      const { executeRequestedAt: _requested, ...rest } = action;
      return { ...rest, error };
    });
  }

  async markOutcomeReported(id: string): Promise<PendingAction> {
    return this.mutate(id, (action, now) => ({ ...action, outcomeReportedAt: now.toISOString() }));
  }

  watch(onChange: () => void): () => void {
    return watchDataFile(this.filePath, onChange);
  }

  async markExecuted(id: string): Promise<PendingAction> {
    const current = await this.get(id);
    if (current && current.status !== "approved") {
      throw new ActionStateError(`Cannot execute action: action is not in "approved" status`);
    }
    await this.claimForExecution(id);
    return this.completeExecution(id, null);
  }
  async recoverInterrupted(olderThanMs: number, now: Date = new Date(), owner?: string): Promise<PendingAction[]> {
    const cutoff = now.getTime() - olderThanMs;
    return withFileLock(this.filePath, async () => {
      const actions = await this.read();
      const recovered: PendingAction[] = [];
      const next = actions.map((action) => {
        if (action.status !== "executing") return action;
        if (owner !== undefined && action.executingBy !== owner) return action;
        // Acciones de antes de executingSince: se toma la aprobación como inicio.
        const started = Date.parse(action.executingSince ?? action.approvedAt ?? action.createdAt);
        if (Number.isNaN(started) || started > cutoff) return action;
        const { executingSince: _started, executingBy: _owner, ...rest } = action;
        const failed: PendingAction = {
          ...rest,
          status: "failed",
          error: INTERRUPTED_ERROR,
          ...(runsOnApproval(action) ? { uncertain: true } : {}),
        };
        recovered.push(failed);
        return failed;
      });
      if (recovered.length > 0) await writeJsonFile(this.filePath, next);
      return recovered;
    });
  }
}

export function createApprovalsStore(storageDir?: string): ApprovalsStore {
  const dir = storageDir ?? loadConfig().storageDir;
  return new FileApprovalsStore(dir);
}
