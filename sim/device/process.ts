import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";

import { toBuffer, toSamples } from "./audio.js";

const HOST_DIR = fileURLToPath(new URL("../../firmware/esp32/test/host", import.meta.url));

export const UI_MODES = ["encendiendo", "configurar", "sin conexión", "esperando", "escuchando", "pensando", "hablando", "pide permiso", "token rechazado", "acción en cola", "recordatorio"] as const;
export type UiMode = (typeof UI_MODES)[number];

export type DeviceEvent =
  | { at: number; type: "connect" | "closed" | "ping" }
  | { at: number; type: "text"; json: string }
  | { at: number; type: "audio"; pcm: Buffer }
  | { at: number; type: "speaker"; rate: number; samples: Int16Array }
  | { at: number; type: "saved"; what: string }
  | { at: number; type: "log"; warning: boolean; message: string }
  | { at: number; type: "ui"; mode: UiMode; bell: boolean; brightness: number; volume: number; leds: string; screen: Buffer };

let built = false;

/** Compila el equipo simulado (el código C del firmware) si hace falta. */
export function buildDevice(): void {
  if (built) return;
  try {
    execFileSync("make", ["-s", "-C", HOST_DIR, "sim_device"], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (error) {
    const { code, stderr } = error as { code?: string; stderr?: Buffer };
    if (code === "ENOENT") throw new Error("Falta `make`. La simulación compila la lógica del firmware: instala make y gcc (o clang).", { cause: error });
    throw new Error(`No pude compilar el equipo simulado. Hace falta make y gcc (o clang).\n${stderr?.toString() ?? ""}`, { cause: error });
  }
  built = true;
}

/** El proceso sim_device: se le mandan órdenes en bloque y devuelve lo que hizo el equipo. */
export class DeviceProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private buffer = "";
  private errors = "";
  private events: DeviceEvent[] = [];
  private waiting: { left: number; resolve: (events: DeviceEvent[]) => void; reject: (error: Error) => void } | undefined;
  private failed: Error | undefined;
  private exited: Promise<number | null>;
  private tail = "";

  constructor(options: { id: string; token: string; firmware: string; display: boolean; leds: number; startMs: number }) {
    buildDevice();
    this.child = spawn(`${HOST_DIR}/sim_device`, [options.id, options.firmware, options.display ? "1" : "0", String(options.leds), String(options.startMs)], {
      env: { ...process.env, SIM_DEVICE_TOKEN: options.token },
    });
    this.child.stdout.setEncoding("latin1");
    this.child.stdout.on("data", (text: string) => this.read(text));
    this.child.stderr.on("data", (text: Buffer) => (this.errors += text.toString()));
    this.exited = new Promise((resolve) => {
      const done = (code: number | null, why: string): void => {
        this.failed ??= new Error(`El equipo simulado terminó (${why}).\n${this.errors}`);
        this.waiting?.reject(this.failed);
        this.waiting = undefined;
        resolve(code);
      };
      this.child.on("error", (error) => done(null, error.message));
      this.child.on("close", (code, signal) => done(code, signal ?? `código ${code}`));
    });
    this.child.stdin.on("error", () => undefined); // Lo informa "close".
  }

  run(commands: string[]): Promise<DeviceEvent[]> {
    if (this.failed) return Promise.reject(this.failed);
    if (this.waiting) return Promise.reject(new Error("El equipo todavía no respondió a lo anterior."));
    return new Promise((resolve, reject) => {
      this.waiting = { left: commands.length, resolve, reject };
      this.child.stdin.write(`${commands.join("\n")}\n`);
    });
  }

  /** Termina y devuelve sus contadores. Falla si ASan o UBSan encontraron algo. */
  async close(): Promise<{ micSent: number; micLost: number; eventsLost: number }> {
    this.child.stdin.end("Q\n");
    const code = await this.exited;
    if (code !== 0) throw this.failed ?? new Error("El equipo simulado falló.");
    const [micSent = 0, micLost = 0, eventsLost = 0] = this.tail.trim().split(" ").map(Number);
    return { micSent, micLost, eventsLost };
  }

  kill(): void {
    this.child.kill("SIGKILL");
  }

  private read(text: string): void {
    this.buffer += text;
    let from = 0;
    for (let end = this.buffer.indexOf("\n"); end >= 0; end = this.buffer.indexOf("\n", from)) {
      this.line(this.buffer.slice(from, end));
      from = end + 1;
    }
    this.buffer = this.buffer.slice(from);
  }

  private line(line: string): void {
    if (line !== ".") {
      if (this.waiting) this.events.push(parseEvent(line));
      else this.tail = line;
      return;
    }
    const waiting = this.waiting;
    if (!waiting || (waiting.left -= 1) > 0) return;
    this.waiting = undefined;
    const events = this.events;
    this.events = [];
    waiting.resolve(events);
  }
}

function parseEvent(line: string): DeviceEvent {
  const [time = "", type = "", ...parts] = line.split(" ");
  const at = Number(time);
  const rest = (): string => Buffer.from(parts.join(" "), "latin1").toString("utf8");
  switch (type) {
    case "connect":
    case "closed":
    case "ping":
      return { at, type };
    case "text":
      return { at, type, json: rest() };
    case "audio":
      return { at, type, pcm: Buffer.from(parts[0] ?? "", "hex") };
    case "speaker":
      return { at, type, rate: Number(parts[0]), samples: toSamples(Buffer.from(parts[1] ?? "", "hex")) };
    case "saved":
      return { at, type, what: rest() };
    case "log":
      return { at, type, warning: parts.shift() === "w", message: rest() };
    case "ui": {
      const [mode, bell, brightness, volume, leds = "", screen = ""] = parts;
      return {
        at,
        type,
        mode: UI_MODES[Number(mode)] as UiMode,
        bell: bell === "1",
        brightness: Number(brightness),
        volume: Number(volume),
        leds,
        screen: Buffer.from(screen, "hex"),
      };
    }
    default:
      throw new Error(`Respuesta desconocida del equipo simulado: ${line.slice(0, 80)}`);
  }
}

export const micCommand = (samples: Int16Array): string => `M ${toBuffer(samples).toString("hex")}`;

/** Un mensaje del WebSocket como lo entrega esp_websocket_client: marcos, y cada marco de a 4096 bytes. */
export function frameCommands(data: Buffer, binary: boolean, fragments: number[] = []): string[] {
  const out: string[] = [];
  const cuts = [...fragments.filter((n) => n > 0 && n < data.length), data.length].sort((a, b) => a - b);
  let start = 0;
  cuts.forEach((end, i) => {
    const op = i > 0 ? 0 : binary ? 2 : 1;
    const fin = i === cuts.length - 1 ? 1 : 0;
    const frame = data.subarray(start, end);
    for (let at = 0; at === 0 || at < frame.length; at += 4096) {
      out.push(`F ${op} ${fin} ${frame.length} ${at} ${frame.subarray(at, at + 4096).toString("hex")}`);
    }
    start = end;
  });
  return out;
}
