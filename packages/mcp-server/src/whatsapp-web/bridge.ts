import { randomUUID } from "node:crypto";

import { normalizePhone } from "@social-pilot/core";

/** Qué ve la extensión en la pestaña: lista para enviar, pidiendo el código QR o cargando. */
export const PAGE_STATES = ["ready", "login", "loading"] as const;
export type PageState = (typeof PAGE_STATES)[number];
export type BridgeStatus = PageState | "closed";
export type Outcome = "sent" | "failed" | "uncertain";

export type PageJob = {
  id: string;
  to: string;
  text: string;
  /** La pestaña ya fue a buscar el chat: falta comprobarlo y enviar. */
  opened: boolean;
  remainingMs: number;
};

/** Seguro que el mensaje no salió. */
export class NotDeliveredError extends Error {
  override name = "NotDeliveredError";
}

/** Se presionó enviar y no se sabe en qué quedó. */
export class UnknownDeliveryError extends Error {
  override name = "UnknownDeliveryError";
}

type Job = {
  id: string;
  to: string;
  text: string;
  stage: "queued" | "opened" | "sending";
  tab?: number;
  deadline: number;
  settle: (outcome: Outcome, detail?: string) => void;
};

/** Menos que los 30 s que espera el hub de conectores: la respuesta tiene que llegar antes. */
export const SEND_TIMEOUT_MS = 25_000;
/** Cuánto queda abierta una consulta de la extensión sin nada que hacer. */
export const POLL_WAIT_MS = 20_000;
/** Sin noticias de la pestaña en este tiempo, está cerrada. */
const SEEN_TTL_MS = POLL_WAIT_MS + 10_000;

const CLOSED_REASON: Record<Exclude<BridgeStatus, "ready">, string> = {
  closed: "No hay ninguna pestaña de WhatsApp Web abierta con la extensión.",
  login: "WhatsApp Web está abierto, pero falta iniciar sesión.",
  loading: "WhatsApp Web todavía está cargando.",
};

/**
 * Pasa un mensaje a la vez a la pestaña de WhatsApp Web de la persona. La
 * extensión pregunta (`poll`), pide permiso justo antes de presionar enviar
 * (`begin`, una sola vez por mensaje) y cuenta cómo terminó (`finish`). Lo que
 * vence antes de `begin` no salió; después, el resultado es incierto.
 */
export class WhatsAppWebBridge {
  private seen: { state: PageState; at: number } | undefined;
  private job: Job | undefined;
  private wake = new Set<() => void>();

  constructor(private readonly options: { sendTimeoutMs?: number; pollWaitMs?: number; now?: () => number } = {}) {}

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  status(): BridgeStatus {
    return this.seen && this.now() - this.seen.at < SEEN_TTL_MS ? this.seen.state : "closed";
  }

  async send(input: { to: string; text: string }): Promise<void> {
    const to = normalizePhone(input.to);
    if (this.job) throw new NotDeliveredError("No se envió: ya se está enviando otro mensaje.");
    const status = this.status();
    if (status !== "ready") throw new NotDeliveredError(`No se envió. ${CLOSED_REASON[status]}`);

    const timeoutMs = this.options.sendTimeoutMs ?? SEND_TIMEOUT_MS;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (job.stage === "sending") job.settle("uncertain", "WhatsApp Web no confirmó el envío a tiempo.");
        else job.settle("failed", "WhatsApp Web no abrió el chat a tiempo.");
      }, timeoutMs);
      const job: Job = {
        id: randomUUID(),
        to,
        text: input.text,
        stage: "queued",
        deadline: this.now() + timeoutMs,
        settle: (outcome, detail = "") => {
          clearTimeout(timer);
          this.job = undefined;
          if (outcome === "sent") resolve();
          else if (outcome === "failed") reject(new NotDeliveredError(`No se envió. ${detail}`.trim()));
          else reject(new UnknownDeliveryError(`No sé si salió: revisa el chat en WhatsApp antes de repetirlo. ${detail}`.trim()));
        },
      };
      this.job = job;
      for (const wake of [...this.wake]) wake();
    });
  }

  /** La pestaña dice cómo está y espera un mensaje. `undefined`: nada por ahora. */
  async poll(page: { tab: number; state: PageState }, signal?: AbortSignal): Promise<PageJob | undefined> {
    this.seen = { state: page.state, at: this.now() };
    const found = this.take(page);
    if (found) return found;
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.wake.delete(done);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      // Mientras carga o pide el QR se contesta rápido, para enterarse apenas cambie.
      const timer = setTimeout(done, page.state === "ready" ? (this.options.pollWaitMs ?? POLL_WAIT_MS) : 1000);
      this.wake.add(done);
      signal?.addEventListener("abort", done, { once: true });
      if (signal?.aborted) done();
    });
    if (signal?.aborted) return undefined;
    return this.take(page);
  }

  private take(page: { tab: number; state: PageState }): PageJob | undefined {
    const job = this.job;
    if (!job || job.stage === "sending") return undefined;
    if (job.stage === "queued") {
      if (page.state !== "ready") return undefined;
      job.stage = "opened";
      job.tab = page.tab;
      return this.view(job, false);
    }
    // Volvió después de recargar: solo la misma pestaña sigue con el mensaje.
    return job.tab === page.tab ? this.view(job, true) : undefined;
  }

  private view(job: Job, opened: boolean): PageJob {
    return { id: job.id, to: job.to, text: job.text, opened, remainingMs: Math.max(0, job.deadline - this.now()) };
  }

  /** Permiso para presionar enviar. Se da una sola vez y nunca a un mensaje vencido. */
  begin(id: string): boolean {
    if (!this.job || this.job.id !== id || this.job.stage !== "opened") return false;
    this.job.stage = "sending";
    return true;
  }

  finish(id: string, outcome: Outcome, detail?: string): boolean {
    const job = this.job;
    if (!job || job.id !== id) return false;
    // Sin permiso no se presionó nada; con permiso, un fallo ya no garantiza que no salió.
    const real = job.stage === "sending" ? (outcome === "failed" ? "uncertain" : outcome) : "failed";
    job.settle(real, detail);
    return true;
  }
}
