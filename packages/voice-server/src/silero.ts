/**
 * Silero VAD v6 (16 kHz) en TypeScript, sin dependencias nativas.
 *
 * Portado de `src/silero_vad/tinygrad_model.py` de silero-vad 6.3
 * (https://github.com/snakers4/silero-vad), con los pesos sin cambios de
 * `silero_vad_16k.safetensors`. MIT, Copyright (c) 2020-present Silero Team.
 * Ver THIRD_PARTY_NOTICES.md.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SILERO_SAMPLE_RATE = 16_000;
export const SILERO_FRAME_SAMPLES = 512;
export const SILERO_MODEL_PATH = fileURLToPath(new URL("../models/silero_vad_16k.safetensors", import.meta.url));

/** Muestras del trozo anterior que el modelo ve antes de cada trozo. */
const CONTEXT = 64;
/** Muestras reflejadas al final. */
const PAD = 64;
const FFT = 256;
const HOP = 128;
const BINS = FFT / 2 + 1;
const STEPS = (CONTEXT + SILERO_FRAME_SAMPLES + PAD - FFT) / HOP + 1;
const HIDDEN = 128;

/** Convolución con kernel de 3 y relleno de 1, seguida de ReLU. */
type Conv = { weight: Float32Array; bias: Float32Array; inputs: number; outputs: number; stride: number };

/** Los datos van por paso y después por canal. */
function convolve({ weight, bias, inputs, outputs, stride }: Conv, x: Float32Array): Float32Array {
  const steps = x.length / inputs;
  const outSteps = Math.floor((steps - 1) / stride) + 1;
  const out = new Float32Array(outSteps * outputs);
  for (let t = 0; t < outSteps; t++) {
    for (let o = 0; o < outputs; o++) {
      let sum = bias[o] as number;
      for (let k = 0; k < 3; k++) {
        const step = t * stride + k - 1;
        if (step < 0 || step >= steps) continue;
        for (let i = 0; i < inputs; i++) sum += (weight[(o * inputs + i) * 3 + k] as number) * (x[step * inputs + i] as number);
      }
      out[t * outputs + o] = Math.max(0, sum);
    }
  }
  return out;
}

const sigmoid = (v: number): number => 1 / (1 + Math.exp(-v));

/** Pesos del modelo; se cargan una vez y los comparten todas las conexiones. */
export class SileroModel {
  readonly stft: Float32Array;
  readonly convs: readonly Conv[];
  readonly inputWeight: Float32Array;
  readonly inputBias: Float32Array;
  readonly hiddenWeight: Float32Array;
  readonly hiddenBias: Float32Array;
  readonly outWeight: Float32Array;
  readonly outBias: number;

  constructor(file: Buffer) {
    const tensor = readSafetensors(file);
    const conv = (name: string, inputs: number, outputs: number, stride: number): Conv => ({
      weight: tensor(`${name}.weight`, [outputs, inputs, 3]),
      bias: tensor(`${name}.bias`, [outputs]),
      inputs,
      outputs,
      stride,
    });
    this.stft = tensor("stft_conv.weight", [2 * BINS, 1, FFT]);
    this.convs = [conv("conv1", BINS, 128, 1), conv("conv2", 128, 64, 2), conv("conv3", 64, 64, 2), conv("conv4", 64, HIDDEN, 1)];
    this.inputWeight = tensor("lstm_cell.weight_ih", [4 * HIDDEN, HIDDEN]);
    this.inputBias = tensor("lstm_cell.bias_ih", [4 * HIDDEN]);
    this.hiddenWeight = tensor("lstm_cell.weight_hh", [4 * HIDDEN, HIDDEN]);
    this.hiddenBias = tensor("lstm_cell.bias_hh", [4 * HIDDEN]);
    this.outWeight = tensor("final_conv.weight", [1, HIDDEN, 1]);
    this.outBias = tensor("final_conv.bias", [1])[0] as number;
  }

  static load(path: string = SILERO_MODEL_PATH): SileroModel {
    return new SileroModel(readFileSync(path));
  }

  /** Estado propio de un audio continuo. */
  stream(): SileroStream {
    return new SileroStream(this);
  }
}

export class SileroStream {
  private readonly input = new Float32Array(CONTEXT + SILERO_FRAME_SAMPLES + PAD);
  private hidden = new Float32Array(HIDDEN);
  private cell = new Float32Array(HIDDEN);

  constructor(private readonly model: SileroModel) {}

  /** Probabilidad (0 a 1) de que el trozo de 512 muestras tenga voz. */
  process(frame: Int16Array): number {
    const { model, input } = this;
    const end = CONTEXT + SILERO_FRAME_SAMPLES;
    input.copyWithin(0, end - CONTEXT, end);
    for (let i = 0; i < SILERO_FRAME_SAMPLES; i++) input[CONTEXT + i] = (frame[i] as number) / 32768;
    for (let i = 0; i < PAD; i++) input[end + i] = input[end - 2 - i] as number;

    let x = new Float32Array(STEPS * BINS);
    for (let t = 0; t < STEPS; t++) {
      for (let bin = 0; bin < BINS; bin++) {
        let re = 0;
        let im = 0;
        for (let i = 0; i < FFT; i++) {
          const sample = input[t * HOP + i] as number;
          re += (model.stft[bin * FFT + i] as number) * sample;
          im += (model.stft[(BINS + bin) * FFT + i] as number) * sample;
        }
        x[t * BINS + bin] = Math.sqrt(re * re + im * im);
      }
    }
    for (const conv of model.convs) x = convolve(conv, x) as Float32Array<ArrayBuffer>;
    this.remember(x);

    let out = model.outBias;
    for (let i = 0; i < HIDDEN; i++) out += (model.outWeight[i] as number) * Math.max(0, this.hidden[i] as number);
    return sigmoid(out);
  }

  /** Un paso de la LSTM; las compuertas van en el orden de PyTorch: entrada, olvido, celda y salida. */
  private remember(x: Float32Array): void {
    const { inputWeight, inputBias, hiddenWeight, hiddenBias } = this.model;
    const gate = (row: number): number => {
      let sum = (inputBias[row] as number) + (hiddenBias[row] as number);
      const at = row * HIDDEN;
      for (let i = 0; i < HIDDEN; i++) {
        sum += (inputWeight[at + i] as number) * (x[i] as number) + (hiddenWeight[at + i] as number) * (this.hidden[i] as number);
      }
      return sum;
    };
    const hidden = new Float32Array(HIDDEN);
    const cell = new Float32Array(HIDDEN);
    for (let i = 0; i < HIDDEN; i++) {
      cell[i] = sigmoid(gate(HIDDEN + i)) * (this.cell[i] as number) + sigmoid(gate(i)) * Math.tanh(gate(2 * HIDDEN + i));
      hidden[i] = sigmoid(gate(3 * HIDDEN + i)) * Math.tanh(cell[i] as number);
    }
    this.hidden = hidden;
    this.cell = cell;
  }
}

/** Lector mínimo de safetensors: largo de la cabecera, cabecera JSON y los datos en little-endian. */
function readSafetensors(file: Buffer): (name: string, shape: readonly number[]) => Float32Array {
  const headerBytes = file.length >= 8 ? Number(file.readBigUInt64LE(0)) : 0;
  if (headerBytes === 0 || 8 + headerBytes > file.length) throw new Error("El modelo de Silero no es un safetensors válido.");
  const header = JSON.parse(file.toString("utf8", 8, 8 + headerBytes)) as Record<
    string,
    { dtype: string; shape: number[]; data_offsets: [number, number] } | undefined
  >;
  return (name, shape) => {
    const info = header[name];
    const size = shape.reduce((a, b) => a * b, 1);
    const [from, to] = info?.data_offsets ?? [0, 0];
    if (!info || info.dtype !== "F32" || info.shape.join() !== shape.join() || to - from !== size * 4 || 8 + headerBytes + to > file.length) {
      throw new Error(`El modelo de Silero no trae ${name} como se esperaba.`);
    }
    return Float32Array.from({ length: size }, (_, i) => file.readFloatLE(8 + headerBytes + from + i * 4));
  };
}
