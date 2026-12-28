import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { createApprovalExecutor, type ApprovalExecutor } from "@social-pilot/api";
import {
  ActionService,
  createApprovalsStore,
  createAuditLog,
  createDeviceRegistry,
  createLogger,
  createPlanner,
  FileQuotaStore,
  type ApprovalsStore,
  type DeviceRegistry,
  type Planner,
} from "@social-pilot/core";
import {
  createAnnouncer,
  createDeviceApprovals,
  createVoiceServer,
  offlineNotice,
  SileroModel,
  type RespondOptions,
  type ServerMessage,
  type SpeakOptions,
  type VoiceServer,
  type VoiceServerConfig,
} from "@social-pilot/voice-server";
import { WebSocket } from "ws";

import { MicTrack, SpeakerTrack, tone, TTS_RATE, type Heard } from "./audio.js";
import { immediate, seeded, SimClock } from "./clock.js";
import { DeviceProcess, frameCommands, micCommand, type DeviceEvent, type UiMode } from "./process.js";

const STEP_MS = 10;
/** Una fecha fija: los recordatorios dependen de la hora y el informe tiene que salir igual siempre. */
const EPOCH = Date.parse("2026-12-26T12:00:00.000Z");
const STT_MS = 300;
const TTS_FIRST_MS = 150;
/** Velocidad del TTS falso respecto de lo que suena. */
const TTS_SPEED = 5;

export type TimelineEntry = { ms: number; who: "equipo" | "servidor" | "escenario"; what: string; detail?: string };
export type LinkOptions = { latencyMs?: number; jitterMs?: number; fragment?: boolean };
export type Spoken = { tone: number; text: string; at: number; ms: number };
export type Turn = (text: string, options: RespondOptions, rig: Rig) => Promise<string>;

/** Whisper y Piper en lugar de los falsos (`--real`): el reloj pasa a ser el de la máquina. */
export type RealEngines = {
  /** Voz de la persona, a 16 kHz. */
  voice(text: string): Promise<Int16Array>;
  transcribe(pcm: Buffer, sampleRate: number, signal: AbortSignal): Promise<string>;
  speak(text: string, options: SpeakOptions): Promise<void>;
};

/**
 * `real`: reloj de la máquina, y los motores que traiga en lugar de los falsos.
 * `external`: además se conecta un equipo que no maneja el banco (QEMU).
 */
export type RigOptions = { seed?: number; respond?: Turn; real?: Partial<RealEngines> | undefined; external?: boolean };

/** La simulación no puede confundirse con un entorno real. */
export function assertSimulationAllowed(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV === "production") throw new Error("La simulación no corre con NODE_ENV=production.");
}

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => probe.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Un equipo simulado conectado por una red simulada. */
export class SimDevice {
  readonly speaker = new SpeakerTrack();
  readonly timeline: TimelineEntry[] = [];
  readonly received: Array<{ ms: number; message: ServerMessage }> = [];
  readonly sent: Array<{ ms: number; message: Record<string, unknown> }> = [];
  readonly audioIn: Array<{ ms: number; bytes: number; rate: number }> = [];
  readonly screens: Array<{ ms: number; mode: UiMode; screen: Buffer }> = [];
  readonly modes: Array<{ ms: number; mode: UiMode }> = [];
  readonly mic: MicTrack;
  mode: UiMode = "sin conexión";
  bell = false;
  brightness = 100;
  volume = 70;
  connects = 0;
  linkUp = true;
  private link: Required<LinkOptions> = { latencyMs: 0, jitterMs: 0, fragment: false };
  private ws: WebSocket | undefined;
  /** Conexiones que el equipo abandonó sin que el servidor se entere. */
  private readonly orphans: WebSocket[] = [];
  private readonly unanswered = new Set<WebSocket>();
  private inbox: Array<{ at: number; commands: string[] }> = [];
  private outbox: Array<{ at: number; send: (ws: WebSocket) => void }> = [];
  private commands: string[] = [];
  private lastArrival = 0;
  private rate = TTS_RATE;
  private micAt: number;
  private readonly random: () => number;

  constructor(
    readonly name: string,
    private readonly rig: Rig,
    private readonly process: DeviceProcess,
    seed: number,
  ) {
    this.random = seeded(seed + 1);
    this.mic = new MicTrack(seed);
    this.micAt = rig.now;
  }

  // ---- Lo que hace la persona ----

  wake(): void {
    this.note("escenario", "dice «Hi ESP»");
    this.commands.push("W");
  }

  hold(button: "aprobar" | "rechazar", pressed: boolean): void {
    this.note("escenario", `${pressed ? "aprieta" : "suelta"} ${button}`);
    this.commands.push(`B ${button === "aprobar" ? 0 : 1} ${pressed ? 1 : 0}`);
  }

  async press(button: "aprobar" | "rechazar", ms: number): Promise<void> {
    this.hold(button, true);
    await this.rig.wait(ms);
    this.hold(button, false);
    await this.rig.wait(40);
  }

  /** Habla desde ahora. No espera a que termine. */
  async say(text: string): Promise<{ from: number; to: number }> {
    this.note("escenario", "la persona dice", text);
    const at = this.rig.now + 20;
    const { real } = this.rig.options;
    if (!real?.voice) return this.mic.say(at, text);
    return this.play(await real.voice(text));
  }

  /** Suena una grabación (16 kHz) frente al micrófono. */
  play(voice: Int16Array): { from: number; to: number } {
    const at = this.rig.now + 20;
    this.mic.mix(at, voice);
    return { from: at, to: at + (voice.length * 1000) / 16_000 };
  }

  // ---- Lo que le pasa a la red y al equipo ----

  setLink(options: LinkOptions): void {
    this.link = { ...this.link, ...options };
  }

  cutLink(): void {
    this.note("escenario", "se corta la red sin aviso");
    this.linkUp = false;
    this.commands.push("L 0");
  }

  restoreLink(): void {
    this.note("escenario", "vuelve la red");
    this.linkUp = true;
    this.commands.push("L 1");
    for (const ws of this.unanswered) this.refuse(ws);
    this.unanswered.clear();
  }

  /** Se queda sin luz y tarda unos segundos en volver a la red. El servidor no se entera. */
  async powerCycle(offMs = 4000): Promise<void> {
    this.note("escenario", "corte de luz del equipo");
    this.linkUp = false;
    this.abandon();
    this.commands.push("L 0", "R");
    await this.rig.wait(offMs);
    this.restoreLink();
  }

  /** El equipo deja la conexión y el servidor no se entera: para él sigue abierta. */
  private abandon(): void {
    if (this.ws) this.orphans.push(this.ws);
    this.ws = undefined;
    this.inbox = [];
    this.outbox = [];
  }

  /** El servidor mandó algo por una conexión que el equipo ya no conoce: con red, contesta con un RST. */
  private refuse(ws: WebSocket): void {
    if (!this.linkUp) this.unanswered.add(ws); // TCP lo sigue intentando hasta que vuelva la red.
    else if (this.orphans.includes(ws)) ws.terminate();
  }

  /** Sonidos reconocidos, con la frase del TTS falso a la que corresponden. */
  heard(): Array<Heard & { text: string }> {
    return this.speaker.heard().map((h) => ({
      ...h,
      text: h.tone < 0 ? "(campana)" : (this.rig.spoken.findLast((s) => s.tone === h.tone && s.at <= h.from)?.text ?? "(?)"),
    }));
  }

  /** Mensajes del servidor de un tipo, desde un momento. */
  messages<T extends ServerMessage["type"]>(type: T, since = 0): Array<{ ms: number; message: Extract<ServerMessage, { type: T }> }> {
    return this.received.filter((r) => r.ms >= since && r.message.type === type) as never;
  }

  note(who: TimelineEntry["who"], what: string, detail?: string): void {
    this.timeline.push({ ms: this.rig.now, who, what, ...(detail ? { detail } : {}) });
  }

  // ---- Un paso del reloj ----

  async step(now: number): Promise<void> {
    const commands = [micCommand(this.mic.read(this.micAt, now)), `T ${now}`, ...this.commands.splice(0)];
    while (this.linkUp && this.inbox[0] && this.inbox[0].at <= now) commands.push(...(this.inbox.shift()?.commands ?? []));
    this.micAt = now;
    for (const event of await this.process.run(commands)) await this.handle(event);
    const due = this.outbox.filter((m) => m.at <= now);
    this.outbox = this.outbox.filter((m) => m.at > now);
    for (const { send } of due) if (this.ws?.readyState === WebSocket.OPEN) send(this.ws);
  }

  /** Espera a que el servidor haya leído todo lo mandado y a tener todas sus respuestas. */
  async barrier(): Promise<void> {
    await Promise.all(
      [this.ws, ...this.orphans].map(async (ws) => {
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        await new Promise<void>((resolve) => {
          const done = (): void => {
            ws.off("pong", done);
            ws.off("close", done);
            resolve();
          };
          ws.on("pong", done);
          ws.on("close", done);
          ws.ping();
        });
      }),
    );
  }

  get openSockets(): number {
    return [this.ws, ...this.orphans].filter((ws) => ws?.readyState === WebSocket.OPEN).length;
  }

  async close(): Promise<{ micSent: number; micLost: number; eventsLost: number }> {
    const open = [this.ws, ...this.orphans];
    this.ws = undefined; // La línea de tiempo termina con el escenario, no con este cierre.
    for (const ws of open) ws?.terminate();
    return this.process.close();
  }

  kill(): void {
    for (const ws of [this.ws, ...this.orphans]) ws?.terminate();
    this.process.kill();
  }

  private async handle(event: DeviceEvent): Promise<void> {
    const push = (what: string, detail?: string): void => {
      this.timeline.push({ ms: event.at, who: "equipo", what, ...(detail ? { detail } : {}) });
    };
    switch (event.type) {
      case "connect":
        await this.connect();
        break;
      case "closed":
        push("da por perdida la conexión");
        if (this.linkUp) this.ws?.terminate();
        this.abandon();
        break;
      case "ping":
        if (this.ws?.readyState === WebSocket.OPEN) this.arrive(["P"], this.delay());
        break;
      case "text": {
        const message = JSON.parse(event.json) as Record<string, unknown>;
        this.sent.push({ ms: event.at, message });
        push("manda", message.type === "auth" ? "auth" : event.json);
        this.depart((ws) => ws.send(event.json));
        break;
      }
      case "audio":
        this.depart((ws) => ws.send(event.pcm));
        break;
      case "speaker":
        this.speaker.add(event.at, event.rate, event.samples);
        break;
      case "saved":
        push("guarda en NVS", event.what);
        break;
      case "log":
        push(event.warning ? "aviso" : "registro", event.message);
        break;
      case "ui":
        if (event.mode !== this.mode) {
          push("luces y pantalla", event.mode);
          this.modes.push({ ms: event.at, mode: event.mode });
          this.screens.push({ ms: event.at, mode: event.mode, screen: event.screen });
        }
        this.mode = event.mode;
        this.bell = event.bell;
        this.brightness = event.brightness;
        this.volume = event.volume;
        break;
    }
  }

  private delay(): number {
    return this.link.latencyMs + this.random() * this.link.jitterMs;
  }

  /** TCP entrega en orden: un paquete demorado frena a los que siguen. */
  private arrive(commands: string[], delay = this.delay()): void {
    this.lastArrival = Math.max(this.lastArrival, this.rig.now + delay);
    this.inbox.push({ at: this.lastArrival, commands });
  }

  private depart(send: (ws: WebSocket) => void): void {
    this.outbox.push({ at: Math.max(this.outbox.at(-1)?.at ?? 0, this.rig.now + this.delay()), send });
  }

  private async connect(): Promise<void> {
    this.connects += 1;
    const ws = this.linkUp && this.rig.url ? await openSocket(this.rig.url) : undefined;
    if (!ws) {
      this.commands.push("X");
      return;
    }
    this.note("equipo", "se conecta");
    this.ws = ws;
    this.rig.touch();
    ws.on("ping", () => {
      if (this.linkUp && this.ws === ws) ws.pong();
      else this.refuse(ws);
    });
    ws.on("message", (data, isBinary) => {
      this.rig.touch();
      if (this.ws !== ws) return this.refuse(ws);
      const buffer = Buffer.from(data as Buffer);
      if (isBinary) this.audioIn.push({ ms: this.rig.now, bytes: buffer.length, rate: this.rate });
      else {
        const message = JSON.parse(buffer.toString()) as ServerMessage;
        if (message.type === "audio_start") this.rate = message.sampleRate;
        this.received.push({ ms: this.rig.now, message });
        if (message.type !== "response_delta") this.note("servidor", message.type, describe(message));
      }
      const cuts = this.link.fragment ? [1 + Math.floor(this.random() * buffer.length), 1 + Math.floor(this.random() * buffer.length)] : [];
      this.arrive(frameCommands(buffer, isBinary, [...new Set(cuts)]));
    });
    ws.on("close", () => {
      this.rig.touch();
      if (this.ws !== ws) return;
      this.ws = undefined;
      this.note("servidor", "cierra la conexión");
      this.arrive(["D"]);
    });
    this.arrive(["C"]);
  }
}

function describe(message: ServerMessage): string | undefined {
  const { type: _type, ...rest } = message;
  const text = JSON.stringify(rest);
  return text === "{}" ? undefined : text;
}

function openSocket(url: string): Promise<WebSocket | undefined> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { autoPong: false });
    ws.once("open", () => resolve(ws));
    ws.once("error", () => resolve(undefined));
    ws.on("error", () => undefined);
  });
}

/**
 * El servidor de voz de verdad, con la cola de aprobación, los recordatorios y el registro de equipos
 * de verdad en una carpeta temporal. Son falsos el modelo, el STT, el TTS y las redes donde se publica.
 */
export class Rig {
  readonly clock = new SimClock(EPOCH);
  readonly spoken: Spoken[] = [];
  readonly published: string[] = [];
  readonly transcripts: string[] = [];
  readonly devices: SimDevice[] = [];
  /** Qué contesta el modelo falso; un escenario lo puede cambiar. */
  respond: Turn;
  url: string | undefined;
  registry!: DeviceRegistry;
  planner!: Planner;
  approvals!: ApprovalsStore;
  actions!: ActionService;
  private dir = "";
  private port = 0;
  private server: VoiceServer | undefined;
  private executor!: ApprovalExecutor;
  private announce: (() => Promise<void>) | undefined;
  private activity = 0;
  private readonly pending = new Set<Promise<unknown>>();
  private disk: Promise<void> = Promise.resolve();
  private readonly startedAt = performance.now();
  private readonly silero = SileroModel.load();
  private failure: unknown;

  private constructor(readonly options: RigOptions) {
    this.respond = options.respond ?? (async (text, turn) => this.write(`Entendido: ${text}.`, turn));
  }

  static async create(options: RigOptions = {}): Promise<Rig> {
    assertSimulationAllowed();
    const rig = new Rig(options);
    rig.dir = await fs.mkdtemp(path.join(os.tmpdir(), "sim-device-"));
    rig.registry = createDeviceRegistry({ storageDir: rig.dir });
    rig.planner = createPlanner({ storageDir: rig.dir, timeZone: "America/Santiago", now: rig.clock.date });
    rig.approvals = createApprovalsStore(rig.dir);
    const deps = {
      approvalsStore: rig.approvals,
      auditLog: createAuditLog(rig.dir),
      quotaStore: new FileQuotaStore(rig.dir, {}, "America/Santiago"),
    };
    rig.actions = new ActionService(deps); // Sin credenciales, como el proceso de voz.
    const logger = createLogger({ service: "sim", level: "error", write: () => undefined });
    rig.executor = createApprovalExecutor({
      approvalsStore: rig.approvals,
      logger,
      service: new ActionService({
        ...deps,
        owner: "api",
        resolveNetworkPublisher: async () => ({
          publish: async (payload) => {
            rig.published.push((payload as { text: string }).text);
            return { externalId: `simulado_${rig.published.length}` };
          },
        }),
      }),
    });
    rig.port = await freePort();
    await rig.startServer();
    rig.every(500, () => rig.track(() => rig.executor.run()));
    // Las mismas vueltas que da packages/voice-server/src/main.ts.
    rig.every(500, () => rig.server?.refreshOutcomes().then(() => rig.server?.refreshPending()));
    rig.every(10_000, () => rig.server?.dropRevoked());
    rig.every(15_000, () => rig.announce?.());
    rig.every(30_000, () => rig.server?.refreshReminders());
    rig.every(5_000, () => rig.track(() => rig.planner.reminders.fireDue())); // El programador de la API.
    return rig;
  }

  get now(): number {
    return this.clock.now();
  }

  touch(): void {
    this.activity += 1;
  }

  /** Da de alta un equipo y lo enciende. */
  async device(name = "Living", options: { display?: boolean; leds?: number } = {}): Promise<SimDevice> {
    const { device, token } = await this.registry.create(name);
    const seed = (this.options.seed ?? 1) * 100 + this.devices.length;
    const child = new DeviceProcess({ id: "sp-51aa01", token, firmware: "0.1.0-sim", display: options.display ?? true, leds: options.leds ?? 12, startMs: this.now });
    const sim = new SimDevice(name, this, child, seed);
    this.devices.push(sim);
    this.ids.set(sim, device.id);
    return sim;
  }
  private readonly ids = new Map<SimDevice, string>();

  revoke(device: SimDevice): Promise<unknown> {
    device.note("escenario", "se borra el equipo en el panel");
    return this.registry.remove(this.ids.get(device) as string);
  }

  async wait(ms: number): Promise<void> {
    for (const end = this.now + ms; this.now < end; ) await this.step();
  }

  /** Avanza hasta que se cumpla. Si no pasa en `maxMs`, el escenario falla. */
  async until(what: string, condition: () => boolean, maxMs = 15_000): Promise<number> {
    for (const end = this.now + maxMs; !condition(); ) {
      if (this.now >= end) throw new Error(`Nunca pasó: ${what} (${maxMs} ms)`);
      await this.step();
    }
    return this.now;
  }

  async startServer(): Promise<void> {
    const { real } = this.options;
    const config: VoiceServerConfig = {
      port: this.port,
      host: "127.0.0.1",
      authToken: "token-compartido-de-la-simulacion",
      clock: this.clock,
      wallNow: this.clock.wallNow,
      silero: this.silero,
      logger: createLogger({ service: "voice", level: "error", write: (line) => (this.failure ??= new Error(line)) }),
      verifyDeviceToken: (token) => this.track(() => this.registry.verify(token)),
      isDeviceActive: async (id) => (await this.track(() => this.registry.list())).some((d) => d.id === id),
      approvals: this.trackAll(createDeviceApprovals({ approvalsStore: this.approvals, service: this.actions, devices: this.registry })),
      reminders: () => this.track(() => this.planner.reminders.upcoming({ withinMs: 48 * 3_600_000, max: 16 })),
      onRemindersFired: (fired) =>
        this.track(async () => {
          await this.planner.notifications.markDelivered("voice", fired);
          const texts = await Promise.all(fired.map(async (f) => (await this.planner.reminders.get(f.reminderId).catch(() => null))?.text));
          return offlineNotice(texts.filter((t): t is string => !!t));
        }),
      processAudio: async (pcm, session, { signal }) => {
        const text = real?.transcribe ? await real.transcribe(pcm, session.sampleRate, signal) : await this.transcribe(pcm, signal);
        this.transcripts.push(text);
        return text;
      },
      respond: (text, _session, options) => this.respond(text, options, this),
      speak: (text, _session, options) => (real?.speak ? this.speakReal(real.speak, text, options) : this.speak(text, options)),
    };
    const server = createVoiceServer(config);
    await server.start();
    this.server = server;
    this.url = `ws://127.0.0.1:${this.port}`;
    this.announce = createAnnouncer({
      canAnnounce: () => server.canAnnounce(),
      claim: () => this.track(() => this.planner.notifications.claim("voice")),
      announce: (id, text, reminderId) => server.announce(id, text, reminderId),
    });
  }

  async stopServer(): Promise<void> {
    for (const device of this.devices) device.note("escenario", "se cae el servidor de voz");
    const server = this.server;
    this.server = undefined;
    this.url = undefined;
    this.announce = undefined;
    await server?.stop();
  }

  /** El modelo falso: piensa un momento y escribe palabra por palabra. */
  async write(text: string, { signal, onText }: RespondOptions): Promise<string> {
    await this.clock.sleep(200, signal);
    for (const word of text.match(/\S+\s*/g) ?? []) {
      onText?.(word);
      await this.clock.sleep(15, signal);
    }
    return text;
  }

  async close(): Promise<Array<{ micSent: number; micLost: number; eventsLost: number }>> {
    try {
      const totals = await Promise.all(this.devices.map((d) => d.close()));
      if (this.failure) throw this.failure;
      return totals;
    } finally {
      for (const device of this.devices) device.kill();
      await this.executor.stop();
      await this.server?.stop();
      await Promise.allSettled(this.pending);
      await fs.rm(this.dir, { recursive: true, force: true });
    }
  }

  private async step(): Promise<void> {
    const target = this.now + STEP_MS;
    if (this.options.real) {
      const ahead = target - (performance.now() - this.startedAt);
      if (ahead > 0) await new Promise((resolve) => setTimeout(resolve, ahead));
    }
    if ((await this.clock.advanceTo(target)) > 0) await this.settle();
    const before = this.activity;
    for (const device of this.devices) await device.step(this.now);
    if (!this.options.real || before !== this.activity) await this.settle();
  }

  /** Un socket cortado de un lado tarda un instante real en cerrarse del otro. */
  private async socketsAgree(): Promise<void> {
    if (this.options.external) return;
    const open = (): number => this.devices.reduce((sum, d) => sum + d.openSockets, 0);
    for (const until = performance.now() + 5000; this.server && this.server.connectionCount() !== open(); await immediate()) {
      if (performance.now() > until) throw new Error("El servidor y el equipo no coinciden en qué conexiones hay.");
    }
  }

  /** Deja que terminen los mensajes en camino y el disco, sin que pase el tiempo simulado. */
  private async settle(): Promise<void> {
    for (let quiet = 0; quiet < 2; ) {
      const before = this.activity;
      await Promise.all(this.devices.map((d) => d.barrier()));
      await this.socketsAgree();
      await immediate();
      while (this.pending.size > 0) {
        await Promise.allSettled(this.pending);
        await immediate();
      }
      quiet = this.activity === before ? quiet + 1 : 0;
    }
  }

  /** Trabajo de disco: el reloj simulado lo espera, y va de a uno para que el orden no dependa del disco. */
  private track<T>(work: () => Promise<T>): Promise<T> {
    this.activity += 1;
    const running = this.disk.then(work);
    this.disk = running.then(
      () => undefined,
      () => undefined,
    );
    this.pending.add(running);
    const done = (): void => {
      this.activity += 1;
      this.pending.delete(running);
    };
    running.then(done, done);
    return running;
  }

  private trackAll<T extends object>(target: T): T {
    return Object.fromEntries(
      Object.entries(target).map(([key, fn]) => [key, (...args: unknown[]) => this.track(() => (fn as (...a: unknown[]) => Promise<unknown>)(...args))]),
    ) as T;
  }

  private every(ms: number, run: () => Promise<unknown> | undefined): void {
    const tick = (): void => {
      run()?.catch((error: unknown) => (this.failure ??= error));
      this.clock.setTimeout(tick, ms);
    };
    this.clock.setTimeout(tick, ms);
  }

  private async transcribe(pcm: Buffer, signal: AbortSignal): Promise<string> {
    await this.clock.sleep(STT_MS, signal);
    return this.devices.map((d) => d.mic.recognize(pcm)).filter(Boolean).join(" ");
  }

  private async speak(text: string, { signal, onChunk }: SpeakOptions): Promise<void> {
    const ms = Math.max(400, text.length * 70);
    const spoken = { tone: this.spoken.length % 14, text, at: this.now, ms };
    this.spoken.push(spoken);
    const pcm = tone(spoken.tone, ms);
    await this.clock.sleep(TTS_FIRST_MS, signal);
    const chunk = Math.round(TTS_RATE * 0.2) * 2;
    for (let at = 0; at < pcm.length; at += chunk) {
      onChunk({ pcm: pcm.subarray(at, at + chunk), sampleRate: TTS_RATE });
      await this.clock.sleep(200 / TTS_SPEED, signal);
    }
  }

  private async speakReal(speak: RealEngines["speak"], text: string, options: SpeakOptions): Promise<void> {
    const spoken = { tone: -2, text, at: this.now, ms: 0 };
    this.spoken.push(spoken);
    await speak(text, {
      ...options,
      onChunk: (chunk) => {
        spoken.ms += (chunk.pcm.length / 2 / chunk.sampleRate) * 1000;
        options.onChunk(chunk);
      },
    });
  }
}
