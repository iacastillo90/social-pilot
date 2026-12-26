import type { ToolProvider, TurnEvent } from "../../packages/assistant/src/index.js";
import {
  createVoiceServer,
  offlineNotice,
  type DeviceApprovals,
  type DeviceSession,
  type FiredReminder,
  type PendingSnapshot,
  type SileroModel,
  type UpcomingReminderInput,
  type VoiceServer,
} from "../../packages/voice-server/src/index.js";
import { tone } from "./wav.js";

/**
 * Servidor de voz real (`packages/voice-server`) con transcripción, modelo y
 * voz falsos. Todo es simulado: nada sale de 127.0.0.1.
 */

export const TTS_RATE = 22050;

export type FakeReply = {
  text: string;
  events?: TurnEvent[];
  /** Llama a una herramienta del equipo antes de responder. */
  tool?: { name: string; args: Record<string, unknown> };
};

export type Brain = (heard: string, ctx: { confirmation?: "approve" | "reject"; tools?: ToolProvider; deviceId: string }) => FakeReply;

/** Duración de la voz falsa: "[60s]" en el texto la fija; si no, 55 ms por letra. */
export function speechMs(text: string): number {
  const fixed = /\[(\d+(?:\.\d+)?)s\]/.exec(text);
  if (fixed) return Number(fixed[1]) * 1000;
  return Math.max(600, text.length * 55);
}

type QueueAction = { id: string; type: string; summary: string; payloadHash: string; decided?: "approved" | "rejected"; reported?: boolean };

export class Harness {
  server: VoiceServer | undefined;
  /** Lo que la transcripción falsa "oye" en cada frase, en orden. */
  heard: string[] = [];
  transcriptions = 0;
  utteranceBytes: number[] = [];
  brain: Brain = (heard) => ({ text: `Entendí: ${heard}.` });
  tokens = new Map<string, string>();
  queue: QueueAction[] = [];
  decisions: Array<{ id: string; decision: string; deviceId: string }> = [];
  reminders: UpcomingReminderInput[] = [];
  reminderTexts = new Map<string, string>();
  firedCalls: FiredReminder[][] = [];
  private timer: NodeJS.Timeout | undefined;

  /** Con Silero (lo que usa producción) en vez del detector por energía. Silero no toma un tono como voz. */
  silero: SileroModel | undefined;

  constructor(readonly port: number) {}

  addDevice(token: string, deviceId: string): void {
    this.tokens.set(token, deviceId);
  }

  revoke(token: string): void {
    this.tokens.delete(token);
  }

  async start(): Promise<void> {
    const approvals: DeviceApprovals = {
      next: async (): Promise<PendingSnapshot> => {
        const open = this.queue.filter((a) => !a.decided);
        const first = open[0];
        return { count: open.length, action: first ? { id: first.id, type: first.type, summary: first.summary, payloadHash: first.payloadHash } : null };
      },
      decide: async (id, decision, payloadHash, deviceId) => {
        const action = this.queue.find((a) => a.id === id && !a.decided);
        if (!action || action.payloadHash !== payloadHash) throw new Error("La acción cambió o ya se decidió");
        action.decided = decision === "approve" ? "approved" : "rejected";
        this.decisions.push({ id, decision, deviceId });
        return action.decided;
      },
      outcomes: async () =>
        this.queue
          .filter((a) => a.decided === "approved" && !a.reported)
          .map((a) => ({ id: a.id, status: "executed" as const, text: "Listo: se publicó en LinkedIn (simulado)." })),
      reported: async (id) => {
        const a = this.queue.find((q) => q.id === id);
        if (a) a.reported = true;
      },
    };
    const server = createVoiceServer({
      port: this.port,
      host: "127.0.0.1",
      // Sin token compartido el servidor acepta cualquiera (modo desarrollo): acá solo valen los de cada equipo.
      authToken: "sim-sin-token-compartido",
      ...(this.silero ? { silero: this.silero } : {}),
      verifyDeviceToken: async (token) => {
        const id = this.tokens.get(token);
        return id ? { id } : undefined;
      },
      heartbeatMs: 0,
      processAudio: async (audio: Buffer) => {
        this.transcriptions += 1;
        this.utteranceBytes.push(audio.length);
        return this.heard.shift() ?? "";
      },
      respond: async (text: string, session: DeviceSession, options) => {
        const reply = this.brain(text, {
          ...(options.confirmation ? { confirmation: options.confirmation } : {}),
          ...(options.tools ? { tools: options.tools } : {}),
          deviceId: session.deviceId,
        });
        if (reply.tool && options.tools) await options.tools.callTool(reply.tool.name, reply.tool.args, { signal: options.signal });
        for (const e of reply.events ?? []) options.onEvent?.(e);
        return reply.text;
      },
      // Como Piper: genera mucho más rápido de lo que suena.
      speak: async (text, _session, { signal, onChunk }) => {
        let left = speechMs(text);
        while (left > 0 && !signal.aborted) {
          const ms = Math.min(250, left);
          onChunk({ pcm: tone(ms, TTS_RATE, 6000, 330), sampleRate: TTS_RATE });
          left -= ms;
          await new Promise((r) => setTimeout(r, 5));
        }
      },
      approvals,
      reminders: async () => this.reminders,
      onRemindersFired: async (fired) => {
        this.firedCalls.push(fired);
        const texts = fired.map((f) => this.reminderTexts.get(f.reminderId)).filter((t): t is string => Boolean(t));
        return offlineNotice(texts);
      },
    });
    this.server = server;
    await server.start();
    // El servidor real revisa la cola y los recordatorios por su cuenta (main.ts); aquí, cada 300 ms.
    this.timer = setInterval(() => {
      void server.refreshPending();
      void server.refreshOutcomes();
      void server.refreshReminders();
    }, 300);
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await this.server?.stop();
    this.server = undefined;
  }

  addReminder(id: string, text: string, inMs: number): string {
    const at = new Date(Date.now() + inMs).toISOString();
    // Mismo formato que `planner.reminders.upcoming`: `<recordatorio>@<hora ISO>`.
    const instance = `${id}@${at}`;
    this.reminders.push({ id: instance, text, at });
    this.reminderTexts.set(id, text);
    return instance;
  }

  addPending(id: string, summary: string): void {
    this.queue.push({ id, type: "publish_post", summary, payloadHash: `hash-${id}` });
  }
}
