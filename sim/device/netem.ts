import net from "node:net";

/**
 * Red entre el equipo simulado y el servidor: un proxy TCP en 127.0.0.1 que
 * agrega latencia y jitter (sin desordenar), parte los datos en pedazos chicos
 * (mensajes del WebSocket que llegan fragmentados) y puede cortarse.
 */
export type NetemOptions = {
  latencyMs?: number;
  jitterMs?: number;
  /** Tamaño máximo de cada escritura TCP; 0 no parte. */
  fragmentBytes?: number;
  /** Semilla del jitter, para que sea repetible. */
  seed?: number;
};

export class Netem {
  private server: net.Server | undefined;
  private sockets = new Set<net.Socket>();
  private down = false;
  private rand: () => number;
  port = 0;

  constructor(
    private readonly upstreamPort: number,
    private options: NetemOptions = {},
  ) {
    let x = (options.seed ?? 7) >>> 0 || 7;
    this.rand = () => {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      return (x >>> 0) / 0xffffffff;
    };
  }

  set(options: NetemOptions): void {
    this.options = { ...this.options, ...options };
  }

  async start(): Promise<number> {
    this.server = net.createServer((client) => this.accept(client));
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as net.AddressInfo).port;
    return this.port;
  }

  /** Corta todas las conexiones y rechaza las nuevas hasta `restore`. */
  cut(): void {
    this.down = true;
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
  }

  restore(): void {
    this.down = false;
  }

  async stop(): Promise<void> {
    this.cut();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  private accept(client: net.Socket): void {
    if (this.down) {
      client.destroy();
      return;
    }
    const upstream = net.connect(this.upstreamPort, "127.0.0.1");
    for (const s of [client, upstream]) {
      this.sockets.add(s);
      s.setNoDelay(true);
      s.on("error", () => undefined);
      s.on("close", () => {
        this.sockets.delete(s);
        client.destroy();
        upstream.destroy();
      });
    }
    this.pipe(client, upstream);
    this.pipe(upstream, client);
  }

  /** Una cola en orden por sentido: los pedazos nunca se adelantan entre sí. */
  private pipe(from: net.Socket, to: net.Socket): void {
    const queue: Array<{ at: number; data: Buffer }> = [];
    let timer: NodeJS.Timeout | undefined;
    let lastAt = 0;
    const drain = () => {
      timer = undefined;
      const now = performance.now();
      while (queue.length && queue[0]!.at <= now) {
        const { data } = queue.shift()!;
        if (!to.destroyed) to.write(data);
      }
      if (queue.length) timer = setTimeout(drain, Math.max(0, queue[0]!.at - performance.now()));
    };
    from.on("data", (data: Buffer) => {
      const { latencyMs = 0, jitterMs = 0, fragmentBytes = 0 } = this.options;
      if (latencyMs === 0 && jitterMs === 0 && fragmentBytes === 0 && queue.length === 0) {
        to.write(data);
        return;
      }
      const step = fragmentBytes > 0 ? fragmentBytes : data.length;
      for (let i = 0; i < data.length; i += step) {
        const at = Math.max(lastAt, performance.now() + latencyMs + this.rand() * jitterMs);
        lastAt = at;
        queue.push({ at, data: data.subarray(i, i + step) });
      }
      timer ??= setTimeout(drain, Math.max(0, queue[0]!.at - performance.now()));
    });
    from.on("close", () => clearTimeout(timer));
  }
}
