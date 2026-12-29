import { api, type VoiceServerMessage, type VoiceState } from "./api";
import { Downsampler, floatToPcm16, Pcm16Decoder, VOICE_SAMPLE_RATE, voiceWsUrl } from "./voice-audio";

/** Estado visible del micrófono: el del servidor más "conectando" y "apagado". */
export type VoiceStatus = "off" | "connecting" | VoiceState;

export type VoiceClientEvents = {
  onMessage: (message: VoiceServerMessage) => void;
  onStatus: (status: VoiceStatus) => void;
  /** La sesión terminó; `error` dice por qué si no la cerró la persona. */
  onEnd: (error: string | null) => void;
  /** Lo que la persona pidió hablando y hace el navegador (la cámara). Lo que devuelve va al servidor. */
  onCommand?: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
};

/**
 * Captura en el hilo de audio y manda trozos de ~40 ms al hilo principal, que
 * baja la frecuencia y convierte a PCM16. Va como Blob para no depender del
 * empaquetador.
 */
const CAPTURE_WORKLET = `
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(2048); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor('social-pilot-capture', Capture);
`;

const AUTH_TIMEOUT_MS = 10_000;

/**
 * Conversación por voz desde el dashboard. El navegador pide un pase corto a la
 * API, abre el WebSocket de voz (protocolo v1), manda el micrófono continuo y
 * el servidor decide cuándo terminó cada frase (VAD). La respuesta se escucha
 * mientras se escribe; si la persona habla encima, el servidor corta el audio.
 */
export class VoiceClient {
  private ws: WebSocket | null = null;
  private capture: AudioContext | null = null;
  private playback: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private decoder = new Pcm16Decoder();
  private playRate = 22050;
  private playAt = 0;
  private sources = new Set<AudioBufferSourceNode>();
  private ended = false;

  constructor(private readonly events: VoiceClientEvents) {}

  /** Se llama desde el clic: los AudioContext necesitan un gesto de la persona. */
  async start(conversationId: string | null): Promise<void> {
    const Ctx = window.AudioContext;
    if (!Ctx || !navigator.mediaDevices?.getUserMedia) throw new Error("Este navegador no permite usar el micrófono aquí.");
    this.capture = new Ctx();
    this.playback = new Ctx();
    this.events.onStatus("connecting");
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const session = await api.voice.session();
      await this.connect(session.path, session.ticket, conversationId);
      await this.startCapture();
    } catch (e) {
      this.cleanup();
      this.events.onStatus("off");
      throw e instanceof DOMException && e.name === "NotAllowedError" ? new Error("No diste permiso para usar el micrófono.") : e;
    }
  }

  /** Corta lo que el asistente esté pensando o diciendo, sin apagar el micrófono. */
  cancel(): void {
    this.stopPlayback();
    this.send({ type: "cancel" });
  }

  /** Respuesta con botón a una acción que pide permiso. */
  confirm(decision: "approve" | "reject"): void {
    this.send({ type: "confirm", decision });
  }

  stop(): void {
    this.finish(null);
  }

  private connect(path: string, ticket: string | null, conversationId: string | null): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(voiceWsUrl(window.location, path));
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      let authed = false;
      const timer = window.setTimeout(() => {
        reject(new Error("El servidor de voz no respondió."));
        ws.close();
      }, AUTH_TIMEOUT_MS);

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: "auth",
            token: ticket ?? "",
            deviceId: "dashboard",
            protocol: 1,
            ...(this.events.onCommand ? { capabilities: ["camera"] } : {}),
            ...(conversationId ? { conversationId } : {}),
          }),
        );
      };
      ws.onmessage = (event) => {
        if (typeof event.data !== "string") {
          this.play(event.data as ArrayBuffer);
          return;
        }
        let msg: VoiceServerMessage;
        try {
          msg = JSON.parse(event.data) as VoiceServerMessage;
        } catch {
          return;
        }
        if (!authed) {
          if (msg.type === "auth_ok") {
            authed = true;
            window.clearTimeout(timer);
            resolve();
          } else if (msg.type === "auth_error") {
            window.clearTimeout(timer);
            reject(new Error("El servidor de voz rechazó la sesión. Recarga la página e inténtalo de nuevo."));
          }
          return;
        }
        this.handle(msg);
      };
      ws.onclose = () => {
        window.clearTimeout(timer);
        if (!authed) reject(new Error("No pude conectar con el servidor de voz. ¿Está levantado el perfil voice?"));
        else this.finish("Se cortó la conexión con el servidor de voz.");
      };
    });
  }

  private async startCapture(): Promise<void> {
    const ctx = this.capture;
    if (!ctx || !this.stream) return;
    const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: "text/javascript" }));
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    const source = ctx.createMediaStreamSource(this.stream);
    const node = new AudioWorkletNode(ctx, "social-pilot-capture");
    const downsampler = new Downsampler(ctx.sampleRate, VOICE_SAMPLE_RATE);
    node.port.onmessage = (event: MessageEvent<Float32Array>) => {
      const samples = downsampler.push(event.data);
      if (samples.length && this.ws?.readyState === WebSocket.OPEN) this.ws.send(floatToPcm16(samples));
    };
    // Conectado a un destino mudo para que el navegador mantenga vivo el nodo.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(node).connect(mute).connect(ctx.destination);
    this.node = node;
    await ctx.resume();
    await this.playback?.resume();
    this.send({ type: "audio_start", sampleRate: VOICE_SAMPLE_RATE, format: "pcm16", vad: true });
    this.events.onStatus("listening");
  }

  private handle(msg: VoiceServerMessage): void {
    switch (msg.type) {
      case "state":
        this.events.onStatus(msg.state);
        break;
      case "audio_start":
        this.playRate = msg.sampleRate;
        this.decoder.reset();
        break;
      case "audio_stop":
        this.stopPlayback();
        break;
      case "device_command":
        void this.runCommand(msg.id, msg.name, msg.args);
        return;
      default:
        break;
    }
    this.events.onMessage(msg);
  }

  private async runCommand(id: string, name: string, args: Record<string, unknown>): Promise<void> {
    try {
      if (!this.events.onCommand) throw new Error("Este navegador no puede hacer eso.");
      this.send({ type: "device_result", id, ok: true, result: await this.events.onCommand(name, args) });
    } catch (e) {
      this.send({ type: "device_result", id, ok: false, error: (e as Error).message });
    }
  }

  private play(chunk: ArrayBuffer): void {
    const ctx = this.playback;
    if (!ctx) return;
    const samples = this.decoder.push(chunk);
    if (!samples.length) return;
    const buffer = ctx.createBuffer(1, samples.length, this.playRate);
    buffer.copyToChannel(samples, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    this.playAt = Math.max(this.playAt, ctx.currentTime + 0.05);
    source.start(this.playAt);
    this.playAt += buffer.duration;
    this.sources.add(source);
    source.onended = () => this.sources.delete(source);
  }

  private stopPlayback(): void {
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // Ya terminó.
      }
    }
    this.sources.clear();
    this.playAt = 0;
    this.decoder.reset();
  }

  private send(message: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  private finish(error: string | null): void {
    if (this.ended) return;
    this.ended = true;
    this.cleanup();
    this.events.onStatus("off");
    this.events.onEnd(error);
  }

  private cleanup(): void {
    this.stopPlayback();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onmessage = null;
      if (this.ws.readyState === WebSocket.OPEN) this.ws.close(1000, "bye");
      else if (this.ws.readyState === WebSocket.CONNECTING) this.ws.close();
      this.ws = null;
    }
    this.node?.disconnect();
    this.node = null;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    void this.capture?.close().catch(() => undefined);
    void this.playback?.close().catch(() => undefined);
    this.capture = null;
    this.playback = null;
  }
}
