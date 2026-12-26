import { WebSocket } from "ws";

import { noise } from "./wav.js";
import { FIRMWARE_PLAY_BUFFER_BYTES, SpeakerModel } from "./speaker.js";

/**
 * ESP32-S3 simulado: habla el protocolo de voz v1 como `firmware/esp32/main`. Los botones, los LED y el
 * fin por silencio siguen las reglas de `main/conv.c`; si cambian allá, hay que cambiarlas acá.
 * No reemplaza la prueba en la placa: no hay eco, Wi-Fi, I2S ni palabra de
 * activación reales (ver docs/PRUEBA_HARDWARE.md).
 */

export type Led =
  | "violeta respirando"
  | "rojo respirando"
  | "rojo fijo"
  | "azul tenue"
  | "verde"
  | "ámbar"
  | "azul respirando"
  | "magenta parpadeando"
  | "ámbar parpadeando"
  | "amarillo pulsando";

export type Face = "dormida" | "atenta" | "pensando" | "hablando" | "duda" | "triste" | "recordatorio";

export type TimelineEvent = { t: number; event: string; [k: string]: unknown };

export type SimDeviceOptions = {
  url: string;
  token: string;
  deviceId: string;
  firmware?: string;
  capabilities?: string[];
  /** Bytes de la cola del parlante (el firmware usa 512 KB). */
  playBufferBytes?: number;
  volume?: number;
  brightness?: number;
  display?: boolean;
  /** Espera antes de reconectar tras un corte (el firmware usa unos segundos). */
  reconnectMs?: number;
  /** Espera antes de reintentar con el token rechazado (el firmware, un minuto). */
  reconnectRejectedMs?: number;
  /** Silencio tras el que se cierra la conversación (`SP_FOLLOWUP_MS`, 8 s); 0 no la cierra. */
  followupMs?: number;
  /** Atraso máximo con que suena un recordatorio vencido al prender (el firmware, 30 min). */
  maxLateS?: number;
};

type Reminder = { id: string; at: number; text: string };

const MIC_RATE = 16000;
const MIC_FRAME_MS = 40;

export class SimDevice {
  readonly timeline: TimelineEvent[] = [];
  readonly speaker: SpeakerModel;
  private ws: WebSocket | undefined;
  private readonly t0 = performance.now();
  private closed = false;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private micTimer: NodeJS.Timeout | undefined;
  private reminderTimer: NodeJS.Timeout | undefined;
  private micQueue: Buffer[] = [];
  private micNext = 0;
  private noiseSeed = 1;
  private markAt = 0;
  private lastActivity = 0;
  private lastSpeech = 0;

  connected = false;
  authenticated = false;
  rejected = false;
  connections = 0;
  serverState: "idle" | "listening" | "thinking" | "speaking" = "idle";
  conversation = false;
  confirmation: { tool: string } | undefined;
  pending: { count: number; action: { id: string; payloadHash: string; summary: string } | null } = { count: 0, action: null };
  alert = false;
  volume: number;
  brightness: number;
  reminders: Reminder[] = [];
  fired: string[] = [];
  private clockOffsetS = 0;
  /** Recordatorios que ya sonaron (sin red) o que ya pasaron, para no repetirlos. */
  private done = new Set<string>();
  binaryChunks = 0;
  private waiters: Array<{ match: (e: TimelineEvent) => boolean; resolve: (e: TimelineEvent) => void; since: number }> = [];

  constructor(private readonly options: SimDeviceOptions) {
    this.volume = options.volume ?? 70;
    this.brightness = options.brightness ?? 60;
    this.speaker = new SpeakerModel(options.playBufferBytes ?? FIRMWARE_PLAY_BUFFER_BYTES, this.volume);
  }

  /** Milisegundos desde que se creó el equipo. */
  now(): number {
    return performance.now() - this.t0;
  }

  /** Hora del equipo en segundos desde 1970, la que aprendió del servidor. */
  wallS(): number {
    return Date.now() / 1000 + this.clockOffsetS;
  }

  /** Mismo orden que `show()` en `firmware/esp32/main/app_main.c`. */
  get led(): Led {
    if (this.rejected) return "rojo fijo";
    if (this.alert && !this.conversation) return "amarillo pulsando";
    if (!this.authenticated) return "rojo respirando";
    if (this.confirmation) return "magenta parpadeando";
    if (this.speaker.playing(this.now()) || this.serverState === "speaking") return "azul respirando";
    if (this.serverState === "thinking") return "ámbar";
    if (this.conversation) return "verde";
    return this.pending.action ? "ámbar parpadeando" : "azul tenue";
  }

  get face(): Face | null {
    if (this.options.display === false) return null;
    const led = this.led;
    if (led === "amarillo pulsando") return "recordatorio";
    if (led === "rojo fijo" || led === "rojo respirando") return "triste";
    if (led === "magenta parpadeando") return "duda";
    if (led === "azul respirando") return "hablando";
    if (led === "ámbar") return "pensando";
    if (led === "verde") return "atenta";
    return "dormida";
  }

  log(event: string, data: Record<string, unknown> = {}): TimelineEvent {
    const e: TimelineEvent = { t: Math.round(this.now()), event, ...data };
    this.timeline.push(e);
    for (const w of [...this.waiters]) {
      if (e.t >= w.since && w.match(e)) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        w.resolve(e);
      }
    }
    return e;
  }

  /** Marca desde dónde buscan los próximos `waitFor`. */
  mark(): number {
    this.markAt = this.now();
    return this.markAt;
  }

  /** Espera un evento desde `since` (por defecto, desde la última marca), aunque ya haya llegado. */
  waitFor(match: string | ((e: TimelineEvent) => boolean), timeoutMs = 10000, since = this.markAt): Promise<TimelineEvent> {
    const fn = typeof match === "string" ? (e: TimelineEvent) => e.event === match : match;
    const found = this.timeline.find((e) => e.t >= since && fn(e));
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const w = { match: fn, resolve: (e: TimelineEvent) => (clearTimeout(timer), resolve(e)), since: Math.floor(since) };
      const timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        reject(new Error(`no llegó ${typeof match === "string" ? match : "el evento esperado"} en ${timeoutMs} ms`));
      }, timeoutMs);
      this.waiters.push(w);
    });
  }

  start(): void {
    this.closed = false;
    this.connect();
    this.reminderTimer = setInterval(() => {
      this.checkReminders();
      this.checkFollowup();
    }, 200);
  }

  async stop(): Promise<void> {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.reminderTimer);
    this.stopMic();
    const ws = this.ws;
    if (ws && ws.readyState !== WebSocket.CLOSED) {
      await new Promise<void>((resolve) => {
        ws.once("close", () => resolve());
        ws.terminate();
      });
    }
  }

  private connect(): void {
    if (this.closed) return;
    this.connections += 1;
    const ws = new WebSocket(this.options.url);
    this.ws = ws;
    ws.on("open", () => {
      this.connected = true;
      this.log("connected");
      const caps = this.options.capabilities ?? ["volume", "brightness", "offline_reminders", ...(this.options.display === false ? [] : ["display"])];
      ws.send(
        JSON.stringify({
          type: "auth",
          token: this.options.token,
          deviceId: this.options.deviceId,
          firmware: this.options.firmware ?? "sim-0.1.0",
          protocol: 1,
          capabilities: caps,
          ...(this.fired.length ? { fired: this.fired } : {}),
        }),
      );
    });
    ws.on("message", (data, isBinary) => {
      if (isBinary) this.onAudio(Buffer.from(data as Buffer));
      else this.onMessage(JSON.parse(data.toString()) as Record<string, unknown>);
    });
    ws.on("error", () => undefined);
    ws.on("close", () => {
      if (this.ws !== ws) return;
      const was = this.connected;
      this.connected = false;
      this.authenticated = false;
      this.serverState = "idle";
      this.confirmation = undefined;
      this.pending = { count: 0, action: null };
      this.stopMic();
      this.conversation = false;
      if (was) this.log("disconnected");
      if (this.closed) return;
      const wait = this.rejected ? (this.options.reconnectRejectedMs ?? 60000) : (this.options.reconnectMs ?? 500);
      this.reconnectTimer = setTimeout(() => this.connect(), wait);
    });
  }

  /** Manda un mensaje tal cual (los escenarios lo usan para repetir uno, como haría un equipo con un fallo). */
  sendRaw(msg: Record<string, unknown>): void {
    this.send(msg);
  }

  private send(msg: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private onAudio(pcm: Buffer): void {
    this.binaryChunks += 1;
    this.speaker.write(this.now(), pcm);
  }

  private onMessage(msg: Record<string, unknown>): void {
    const type = String(msg.type);
    switch (type) {
      case "auth_ok":
        this.authenticated = true;
        this.rejected = false;
        this.fired = [];
        this.alert = false;
        this.log("auth_ok");
        return;
      case "auth_error":
        this.rejected = true;
        this.log("auth_error", { reason: msg.reason });
        return;
      case "state":
        this.serverState = msg.state as SimDevice["serverState"];
        // Después de pedir permiso, el próximo "pensando" es la decisión ya tomada.
        if (msg.state === "thinking" || msg.state === "idle") this.confirmation = undefined;
        this.touch();
        this.log("state", { state: msg.state, led: this.led });
        return;
      case "audio_start":
        this.speaker.begin(Number(msg.sampleRate));
        this.log("audio_start", { sampleRate: msg.sampleRate });
        return;
      case "audio_end":
        this.log("audio_end", { playsUntil: Math.round(this.speaker.endsAt()) });
        return;
      case "audio_stop":
        this.speaker.stop(this.now());
        this.log("audio_stop");
        return;
      case "confirmation_required":
        this.confirmation = { tool: String(msg.tool) };
        this.touch();
        this.log("confirmation_required", { tool: msg.tool, led: this.led });
        return;
      case "pending":
        this.pending = msg as unknown as SimDevice["pending"];
        this.log("pending", { count: msg.count, led: this.led });
        return;
      case "device_command":
        this.onCommand(String(msg.id), String(msg.name), (msg.args ?? {}) as Record<string, unknown>);
        return;
      case "reminders":
        this.clockOffsetS = Number(msg.now) - Date.now() / 1000;
        this.reminders = (msg.items as Reminder[]).filter((r) => !this.done.has(r.id));
        this.log("reminders", { count: this.reminders.length });
        return;
      case "metrics":
      case "transcription":
      case "response_text":
      case "announce":
        this.touch();
        this.log(type, pick(msg));
        return;
      case "pending_result":
      case "tool":
      case "error":
      case "pong":
      case "conversation":
        this.log(type, pick(msg));
        return;
      default:
        return;
    }
  }

  private onCommand(id: string, name: string, args: Record<string, unknown>): void {
    const clamp = (v: unknown) => Math.max(0, Math.min(100, Math.round(Number(v))));
    if (name === "set_volume") {
      this.volume = clamp(args.level);
      this.speaker.setVolume(this.volume);
      this.send({ type: "device_result", id, ok: true, result: { volume: this.volume } });
    } else if (name === "set_brightness") {
      this.brightness = clamp(args.level);
      this.send({ type: "device_result", id, ok: true, result: { brightness: this.brightness } });
    } else if (name === "status") {
      this.send({
        type: "device_result",
        id,
        ok: true,
        result: {
          volume: this.volume,
          brightness: this.brightness,
          display: this.options.display !== false,
          firmware: this.options.firmware ?? "sim-0.1.0",
          rssi: -55,
          uptimeS: Math.round(this.now() / 1000),
          offlineReminders: this.reminders.length,
        },
      });
    } else {
      this.send({ type: "device_result", id, ok: false, error: "Orden desconocida" });
    }
    this.log("device_command", { name, volume: this.volume, brightness: this.brightness });
  }

  // --- Micrófono: manda audio continuo en tramas de 40 ms, como el firmware. ---

  /** Abre una conversación como la palabra de activación o el botón Aprobar. */
  wake(): void {
    if (!this.authenticated || this.conversation) return;
    this.conversation = true;
    this.touch();
    this.send({ type: "wake_word_detected", model: "sim" });
    this.send({ type: "audio_start", sampleRate: MIC_RATE, format: "pcm16", vad: true });
    this.log("wake");
    this.startMic();
  }

  /** Vuelve a esperar la palabra de activación. */
  sleep(): void {
    if (!this.conversation) return;
    this.stopMic();
    this.conversation = false;
    this.send({ type: "audio_end" });
    this.log("sleep");
  }

  private touch(): void {
    this.lastActivity = this.now();
  }

  /** Cierra la conversación tras `followupMs` sin actividad, como `check_followup`. */
  private checkFollowup(): void {
    const limit = this.options.followupMs ?? 8000;
    if (!this.conversation || this.confirmation || this.speaker.playing(this.now()) || limit <= 0) return;
    if (this.serverState !== "listening" && this.serverState !== "idle") return;
    const last = Math.max(this.lastActivity, this.lastSpeech, this.speaker.endsAt());
    if (this.now() - last > limit) this.sleep();
  }

  /** Lo que la persona dice (PCM16 16 kHz); se manda en tiempo real. */
  say(pcm: Buffer): Promise<void> {
    this.micQueue.push(pcm);
    const ms = (pcm.length / 2 / MIC_RATE) * 1000;
    this.lastSpeech = this.now() + ms;
    this.log("say", { ms: Math.round(ms) });
    return new Promise((resolve) => setTimeout(resolve, ms + MIC_FRAME_MS));
  }

  private startMic(): void {
    if (this.micTimer) return;
    this.micNext = performance.now();
    const tick = () => {
      if (!this.micTimer) return;
      const frameBytes = (MIC_RATE * 2 * MIC_FRAME_MS) / 1000;
      // Recupera tramas si el temporizador se atrasó: el micrófono no espera.
      while (performance.now() >= this.micNext) {
        let frame: Buffer;
        const head = this.micQueue[0];
        if (head) {
          frame = head.subarray(0, frameBytes);
          if (head.length <= frameBytes) this.micQueue.shift();
          else this.micQueue[0] = head.subarray(frameBytes);
        } else frame = noise(MIC_FRAME_MS, MIC_RATE, 30, this.noiseSeed++);
        if (this.ws?.readyState === WebSocket.OPEN && this.authenticated) this.ws.send(frame);
        this.micNext += MIC_FRAME_MS;
      }
      this.micTimer = setTimeout(tick, Math.max(1, this.micNext - performance.now()));
    };
    this.micTimer = setTimeout(tick, 0);
  }

  private stopMic(): void {
    clearTimeout(this.micTimer);
    this.micTimer = undefined;
    this.micQueue = [];
  }

  // --- Botones, como los describe firmware/esp32/README.md. ---

  /** Solo con la conversación cerrada, como `can_decide_pending` del firmware. */
  private canDecide(): boolean {
    return this.authenticated && Boolean(this.pending.action) && !this.conversation && !this.confirmation;
  }

  private decide(approve: boolean): void {
    const a = this.pending.action!;
    this.send({ type: "decide_pending", id: a.id, decision: approve ? "approve" : "reject", payloadHash: a.payloadHash });
    this.speaker.stop(this.now());
    this.pending = { ...this.pending, action: null }; // el servidor manda el próximo estado de la cola
  }

  /** Botones como `handle_button` de `app_main.c`. */
  pressApprove(long = false): void {
    this.log("button", { button: "aprobar", long });
    if (!long && this.alert) {
      this.alert = false;
      this.speaker.stop(this.now());
      return;
    }
    if (long) {
      if (this.canDecide()) this.decide(true);
      return;
    }
    if (this.confirmation) {
      this.confirmation = undefined;
      this.send({ type: "confirm", decision: "approve" });
      this.touch();
    } else this.wake();
  }

  pressReject(long = false): void {
    this.log("button", { button: "rechazar", long });
    if (!long && this.alert) {
      this.alert = false;
      this.speaker.stop(this.now());
      return;
    }
    if (!long) {
      if (this.confirmation) {
        this.confirmation = undefined;
        this.send({ type: "confirm", decision: "reject" });
        this.touch();
      } else if (this.conversation || this.speaker.playing(this.now())) {
        this.speaker.stop(this.now());
        this.send({ type: "cancel" });
        this.touch();
      }
      return;
    }
    if (this.canDecide()) {
      this.decide(false);
      return;
    }
    this.confirmation = undefined;
    this.speaker.stop(this.now());
    this.send({ type: "cancel" });
    this.sleep();
  }

  // --- Recordatorios sin conexión. ---

  private checkReminders(): void {
    const now = this.wallS();
    for (const r of this.reminders) {
      if (this.done.has(r.id) || r.at > now) continue;
      this.done.add(r.id);
      // Con conexión los dice el servidor; sin ella suena la campana.
      if (this.authenticated) continue;
      if (now - r.at > (this.options.maxLateS ?? 1800)) continue;
      this.fired.push(r.id);
      this.alert = true;
      this.log("chime", { id: r.id, led: this.led, face: this.face });
    }
  }
}

function pick(msg: Record<string, unknown>): Record<string, unknown> {
  const { type: _type, ...rest } = msg;
  return rest;
}
