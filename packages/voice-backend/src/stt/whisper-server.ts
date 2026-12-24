import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import net from 'node:net';

import type { Logger } from '@social-pilot/core';

import type { STTResult, VoiceBackendConfig } from '../types.js';
import { abortError, DEFAULT_TIMEOUT_MS, languageCode, resolveModelPath } from './common.js';
import { pcmToWav, WhisperCppSTT } from './whisper-cpp.js';

type SttConfig = VoiceBackendConfig['stt'];
type Transcriber = Pick<WhisperCppSTT, 'transcribeBuffer' | 'cleanup'>;

const HOST = '127.0.0.1';
const DEFAULT_BINARY = 'whisper-server';
const DEFAULT_START_TIMEOUT_MS = 60_000;
const DEFAULT_RESTART_BASE_MS = 500;
const MAX_RESTART_MS = 30_000;
const HEALTH_POLL_MS = 50;

export interface WhisperServerSTTOptions {
  config: SttConfig;
  logger: Logger;
  /** Motor de respaldo; por defecto, `whisper-cli`. null lo apaga y el fallo del servidor queda a la vista. */
  fallback?: Transcriber | null;
  /** Tiempo máximo para cargar el modelo y responder en /health (default 60000). */
  startTimeoutMs?: number;
  /** Primera espera antes de volver a arrancarlo; se duplica en cada fallo seguido (default 500, tope 30000). */
  restartBaseMs?: number;
}

/**
 * STT sobre `whisper-server` de whisper.cpp: un solo proceso con el modelo cargado
 * para todas las frases. El servidor atiende de a una inferencia, así que la cola se
 * lleva acá: un pedido que espera se puede cancelar sin haber llegado al servidor.
 *
 * El tiempo límite de un pedido cubre la cola, la inferencia y el respaldo juntos. La
 * espera a que cargue el modelo tiene su propio límite y no lo consume.
 */
export class WhisperServerSTT {
  private readonly config: SttConfig;
  private readonly logger: Logger;
  private readonly server: WhisperServerProcess;
  private readonly fallback: Transcriber | null;
  private readonly closing = new AbortController();
  private tail: Promise<void> = Promise.resolve();

  constructor(options: WhisperServerSTTOptions) {
    this.config = options.config;
    this.logger = options.logger;
    this.server = new WhisperServerProcess(options);
    this.fallback = options.fallback === undefined ? new WhisperCppSTT({ config: options.config }) : options.fallback;
  }

  /** Carga el modelo antes de la primera frase. Rechaza si el servidor no queda listo. */
  async initialize(): Promise<void> {
    await this.server.ready();
  }

  async transcribeBuffer(pcm: Buffer, sampleRate = 16000, signal?: AbortSignal): Promise<STTResult> {
    if (pcm.length === 0) {
      throw new Error('No hay audio para transcribir.');
    }

    // Junta los tres motivos para cortar: cancelación, apagado y tiempo límite.
    const stop = new AbortController();
    const onCancel = (): void => stop.abort(abortError());
    for (const source of [signal, this.closing.signal]) {
      if (source?.aborted) onCancel();
      source?.addEventListener('abort', onCancel, { once: true });
    }
    let timer: NodeJS.Timeout | undefined;
    let release: (() => void) | undefined;
    try {
      stop.signal.throwIfAborted();
      let failure: unknown;
      await unlessAborted(this.server.ready(), stop.signal).catch((error: unknown) => {
        failure = error;
      });
      stop.signal.throwIfAborted();

      const timeoutMs = this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      timer = setTimeout(
        () => stop.abort(new Error(`whisper.cpp excedió el tiempo límite (${timeoutMs} ms).`)),
        timeoutMs,
      );
      release = await this.takeTurn(stop.signal);

      const endpoint = this.server.endpoint;
      if (endpoint) {
        try {
          const text = await requestInference(endpoint, pcmToWav(pcm, sampleRate), languageCode(this.config.language), stop.signal);
          this.server.markHealthy();
          return this.result(text);
        } catch (error) {
          // Si lo cortó el tiempo límite, puede estar colgado: arranca otro y no ocupa CPU de más.
          if (stop.signal.aborted && stop.signal.reason?.name !== 'AbortError') {
            this.server.kill('no respondió dentro del tiempo límite');
          }
          stop.signal.throwIfAborted();
          failure = error;
        }
      }
      return await this.transcribeWithFallback(pcm, sampleRate, stop.signal, failure);
    } finally {
      clearTimeout(timer);
      release?.();
      signal?.removeEventListener('abort', onCancel);
      this.closing.signal.removeEventListener('abort', onCancel);
    }
  }

  /** Apaga el servidor y espera a que su proceso termine. Los pedidos en curso se cancelan. */
  async cleanup(): Promise<void> {
    this.closing.abort();
    await this.server.stop();
    await this.fallback?.cleanup();
  }

  private result(text: string): STTResult {
    return { text, confidence: 0.9, language: this.config.language, isFinal: true };
  }

  private async transcribeWithFallback(
    pcm: Buffer,
    sampleRate: number,
    signal: AbortSignal,
    failure: unknown,
  ): Promise<STTResult> {
    const reason = failure instanceof Error ? failure.message : 'whisper-server se está reiniciando.';
    if (!this.fallback) throw new Error(reason);
    this.logger.warn('whisper-server no está disponible: esta frase se transcribe con whisper-cli', { reason });
    try {
      return await this.fallback.transcribeBuffer(pcm, sampleRate, signal);
    } catch (error) {
      signal.throwIfAborted();
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Falló la transcripción. whisper-server: ${reason} whisper-cli: ${message}`, { cause: error });
    }
  }

  /** Espera a que terminen los pedidos anteriores y devuelve la función que cede el turno. */
  private async takeTurn(signal: AbortSignal): Promise<() => void> {
    const previous = this.tail;
    let release = (): void => undefined;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tail = previous.then(() => mine);
    try {
      await unlessAborted(previous, signal);
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }
}

type Endpoint = { port: number; prefix: string };

type Run = {
  /** Se resuelve cuando /health responde; rechaza si el proceso termina antes. */
  ready: Promise<Endpoint>;
  /** Mata el proceso (solo ese PID) y deja anotado el motivo. */
  kill: (reason: string) => void;
  /** Se resuelve cuando el proceso terminó. */
  exited: Promise<void>;
};

/** Mantiene vivo un `whisper-server`: lo arranca, espera que cargue y lo reinicia con espera creciente. */
class WhisperServerProcess {
  /** Dónde atiende; undefined mientras carga, se reinicia o está apagado. */
  endpoint: Endpoint | undefined;
  private run: Run | undefined;
  private failures = 0;
  private lastError: Error | undefined;
  private retryTimer: NodeJS.Timeout | undefined;
  /** No hay binario o modelo: reintentar no lo arregla. */
  private unusable = false;
  private stopped = false;

  constructor(private readonly options: WhisperServerSTTOptions) {}

  /** Lo arranca si hace falta y espera a que cargue. Entre reinicios rechaza enseguida, sin hacer esperar. */
  ready(): Promise<Endpoint> {
    if (this.stopped) return Promise.reject(new Error('whisper-server está apagado.'));
    if (this.run) return this.run.ready;
    if (this.lastError && (this.unusable || this.retryTimer)) return Promise.reject(this.lastError);
    return this.start().ready;
  }

  /** La última frase salió bien: el próximo fallo vuelve a empezar con la espera corta. */
  markHealthy(): void {
    this.failures = 0;
  }

  kill(reason: string): void {
    this.endpoint = undefined;
    this.run?.kill(reason);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const run = this.run;
    this.kill('se apagó');
    await run?.exited;
  }

  private start(): Run {
    const run = this.launch();
    this.run = run;
    const { logger } = this.options;
    const startedAt = Date.now();
    run.ready.then(
      (endpoint) => {
        if (this.stopped || this.run !== run) return;
        this.endpoint = endpoint;
        logger.info('whisper-server listo', { port: endpoint.port, loadMs: Date.now() - startedAt });
      },
      () => undefined,
    );
    void run.exited.then(() => {
      this.run = undefined;
      this.endpoint = undefined;
      if (this.stopped) return;
      this.failures += 1;
      if (this.unusable) {
        logger.warn('whisper-server no se puede ejecutar: se usa whisper-cli', { reason: this.lastError?.message });
        return;
      }
      const base = this.options.restartBaseMs ?? DEFAULT_RESTART_BASE_MS;
      const retryInMs = Math.min(MAX_RESTART_MS, base * 2 ** (this.failures - 1));
      logger.warn('whisper-server se cayó y se va a reiniciar', { reason: this.lastError?.message, retryInMs });
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        this.start();
      }, retryInMs);
      this.retryTimer.unref();
    });
    return run;
  }

  private launch(): Run {
    const binary = this.options.config.serverBinaryPath || process.env.WHISPER_SERVER_BIN || DEFAULT_BINARY;
    const dead = new AbortController();
    let killReason: string | undefined;
    let killChild = (): void => undefined;
    let settleExit = (): void => undefined;
    const exited = new Promise<void>((resolve) => {
      settleExit = resolve;
    });
    const kill = (reason: string): void => {
      killReason ??= reason;
      killChild();
    };
    const fail = (message: string): void => {
      if (dead.signal.aborted) return;
      this.lastError = new Error(message);
      dead.abort(this.lastError);
      settleExit();
    };

    const boot = async (): Promise<Endpoint> => {
      this.unusable = true;
      const modelPath = resolveModelPath(this.options.config);
      await fs.access(modelPath).catch(() => {
        throw new Error(`No se encontró el modelo de Whisper (WHISPER_MODEL, WHISPER_MODEL_PATH): ${modelPath}`);
      });
      this.unusable = false;
      // El prefijo al azar asegura que quien responde es este proceso y no otro que tomó el puerto.
      const endpoint = { port: await freePort(), prefix: `/${randomBytes(16).toString('hex')}` };
      if (killReason) throw new Error(`whisper-server ${killReason}.`);

      const child = spawn(
        binary,
        [
          '-m', modelPath,
          '-l', languageCode(this.options.config.language),
          // Los mismos valores que usa whisper-cli; el servidor trae otros, más rápidos y menos precisos.
          '-bs', '5',
          '-bo', '5',
          '--host', HOST,
          '--port', String(endpoint.port),
          '--request-path', endpoint.prefix,
        ],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      killChild = () => child.kill('SIGKILL');
      // Si el proceso de Node sale sin pasar por cleanup(), el hijo no queda huérfano.
      process.once('exit', killChild);

      // Se consume siempre para no llenar el pipe; solo se guarda lo del arranque, antes de recibir audio.
      let bootLog = '';
      child.stderr.on('data', (chunk: Buffer) => {
        if (!this.endpoint) bootLog = (bootLog + chunk.toString()).slice(-500);
      });
      child.on('error', (error: NodeJS.ErrnoException) => {
        if (child.pid !== undefined) return;
        process.removeListener('exit', killChild);
        this.unusable = error.code === 'ENOENT' || error.code === 'EACCES';
        fail(`No se pudo ejecutar whisper-server (${binary}): ${error.message}`);
      });
      child.on('close', (code, signal) => {
        process.removeListener('exit', killChild);
        const detail = killReason ?? `terminó (${signal ?? `código ${code}`})`;
        fail(`whisper-server ${detail}.${!killReason && !this.endpoint && bootLog ? ` ${bootLog.trim()}` : ''}`);
      });

      const startTimeoutMs = this.options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
      const timer = setTimeout(() => kill(`no estuvo listo en ${startTimeoutMs} ms`), startTimeoutMs);
      try {
        await waitUntilHealthy(endpoint, dead.signal);
      } finally {
        clearTimeout(timer);
      }
      return endpoint;
    };

    const ready = boot().catch((error: unknown) => {
      // Falló antes de lanzar el proceso (modelo o puerto): no hay 'close' que lo avise.
      fail(error instanceof Error ? error.message : String(error));
      throw this.lastError;
    });
    return { ready, kill, exited };
  }
}

/** Puerto libre de la interfaz local, elegido por el sistema. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, HOST, () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/** whisper-server recién abre el puerto cuando el modelo está cargado: hasta entonces rechaza la conexión. */
async function waitUntilHealthy(endpoint: Endpoint, signal: AbortSignal): Promise<void> {
  for (;;) {
    signal.throwIfAborted();
    const attempt = AbortSignal.any([signal, AbortSignal.timeout(1000)]);
    const status = await send(endpoint, 'GET', '/health', {}, undefined, attempt).then(
      (response) => response.status,
      () => 0,
    );
    if (status === 200) return;
    await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_MS));
  }
}

async function requestInference(endpoint: Endpoint, wav: Buffer, language: string, signal: AbortSignal): Promise<string> {
  const boundary = `social-pilot-${randomBytes(12).toString('hex')}`;
  const field = (name: string, value: string): string =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const body = Buffer.concat([
    Buffer.from(
      field('response_format', 'json') +
        field('language', language) +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\n` +
        'Content-Type: audio/wav\r\n\r\n',
    ),
    wav,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const response = await send(
    endpoint,
    'POST',
    '/inference',
    { 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': body.length },
    body,
    signal,
  );
  if (response.status !== 200) throw new Error(`whisper-server respondió ${response.status}.`);
  return parseWhisperServerJson(response.body);
}

/** Extrae el texto de `{"text": "..."}`, con un segmento por línea. Vacío es válido: no se oyó habla. */
export function parseWhisperServerJson(body: string): string {
  let data: { text?: unknown } | null;
  try {
    data = JSON.parse(body) as { text?: unknown } | null;
  } catch {
    throw new Error('Respuesta de whisper-server inválida: no es JSON.');
  }
  if (typeof data?.text !== 'string') {
    throw new Error('Respuesta de whisper-server inválida: falta "text".');
  }
  return data.text
    .split('\n')
    .map((segment) => segment.trim())
    .filter(Boolean)
    .join(' ');
}

/**
 * Pedido HTTP con una conexión propia: al abortar se cierra, y así whisper-server corta la
 * inferencia. Con `node:http` y agente propio el audio nunca pasa por un proxy del entorno.
 */
function send(
  endpoint: Endpoint,
  method: string,
  path: string,
  headers: http.OutgoingHttpHeaders,
  body: Buffer | undefined,
  signal: AbortSignal,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: HOST, port: endpoint.port, path: endpoint.prefix + path, method, headers, signal, agent: new http.Agent() },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    request.on('error', (error) => reject(new Error(`whisper-server cortó la conexión: ${error.message}`)));
    request.end(body);
  });
}

/** Espera la promesa o rechaza con el motivo de la señal, lo que pase primero. */
function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason as Error);
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}
