import { WebSocket } from "ws";

export const PORT = 18765;
export const URL = `ws://127.0.0.1:${PORT}`;

export type Msg = { type: string; data?: Buffer; [k: string]: unknown };

/** Cliente de prueba con cola de mensajes para evitar condiciones de carrera. */
export class TestClient {
  readonly ws: WebSocket;
  private queue: Msg[] = [];
  private waiting: Array<{ resolve: (msg: Msg) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on("message", (data, isBinary) => {
      const msg = isBinary
        ? ({ type: "binary", data: Buffer.from(data as Buffer) } satisfies Msg)
        : (JSON.parse(data.toString()) as Msg);
      const waiter = this.waiting.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(msg);
      } else {
        this.queue.push(msg);
      }
    });
  }

  static async connect(origin?: string, url = URL): Promise<TestClient> {
    const ws = await new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(url, origin ? { origin } : {});
      socket.on("open", () => resolve(socket));
      socket.on("error", reject);
    });
    return new TestClient(ws);
  }

  send(msg: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(msg));
  }

  sendBinary(data: Buffer): void {
    this.ws.send(data);
  }

  next(timeoutMs = 5000): Promise<Msg> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout esperando mensaje")), timeoutMs);
      this.waiting.push({ resolve, reject, timer });
    });
  }

  /** Junta mensajes hasta el primero del tipo pedido (incluido). */
  async until(type: string, timeoutMs = 5000): Promise<Msg[]> {
    const out: Msg[] = [];
    for (;;) {
      const msg = await this.next(timeoutMs);
      out.push(msg);
      if (msg.type === type) return out;
    }
  }

  close(): void {
    this.ws.close();
  }
}

