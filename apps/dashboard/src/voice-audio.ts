/* Piezas puras del audio de voz del dashboard: se prueban sin navegador. */

/** Frecuencia que espera el servidor de voz (whisper.cpp trabaja a 16 kHz). */
export const VOICE_SAMPLE_RATE = 16000;

/**
 * Baja la frecuencia del micrófono (44,1 o 48 kHz) a la del servidor. Cada
 * muestra de salida es el promedio ponderado de la ventana de entrada que cubre,
 * lo que sirve de filtro antialias simple para voz. Guarda el resto entre trozos.
 */
export class Downsampler {
  private readonly step: number;
  private pending = new Float32Array(0);
  private offset = 0;

  constructor(from: number, to: number = VOICE_SAMPLE_RATE) {
    if (!(from > 0) || !(to > 0)) throw new Error("Frecuencia inválida");
    this.step = from / to;
  }

  push(input: Float32Array): Float32Array {
    const buf = new Float32Array(this.pending.length + input.length);
    buf.set(this.pending);
    buf.set(input, this.pending.length);

    const out: number[] = [];
    let start = this.offset;
    while (start + this.step <= buf.length) {
      const end = start + this.step;
      let sum = 0;
      let weight = 0;
      for (let i = Math.floor(start); i < Math.ceil(end); i++) {
        const w = Math.min(i + 1, end) - Math.max(i, start);
        sum += (buf[i] as number) * w;
        weight += w;
      }
      out.push(weight > 0 ? sum / weight : 0);
      start = end;
    }
    const keep = Math.floor(start);
    this.pending = buf.slice(keep);
    this.offset = start - keep;
    return Float32Array.from(out);
  }
}

/** Float32 [-1, 1] a PCM16 little-endian, recortando lo que se pasa de escala. */
export function floatToPcm16(samples: Float32Array): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(samples.length * 2));
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] as number));
    view.setInt16(i * 2, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
  }
  return view.buffer;
}

/**
 * PCM16 little-endian a Float32. Los trozos del WebSocket pueden cortar una
 * muestra a la mitad: el byte suelto se guarda para el siguiente.
 */
export class Pcm16Decoder {
  private carry: number | null = null;

  push(chunk: ArrayBuffer | Uint8Array): Float32Array<ArrayBuffer> {
    const incoming = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    let bytes = incoming;
    if (this.carry !== null) {
      bytes = new Uint8Array(incoming.length + 1);
      bytes[0] = this.carry;
      bytes.set(incoming, 1);
      this.carry = null;
    }
    const usable = bytes.length - (bytes.length % 2);
    if (usable < bytes.length) this.carry = bytes[bytes.length - 1] as number;
    const view = new DataView(bytes.buffer, bytes.byteOffset, usable);
    const out = new Float32Array(usable / 2);
    for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 0x8000;
    return out;
  }

  reset(): void {
    this.carry = null;
  }
}

/** URL del WebSocket de voz en el mismo origen que el dashboard. */
export function voiceWsUrl(location: { protocol: string; host: string }, path: string): string {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${location.host}${path.startsWith("/") ? path : `/${path}`}`;
}
