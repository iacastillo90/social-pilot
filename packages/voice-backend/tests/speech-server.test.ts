import http from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { SpeechServerTTS, speechServerFromEnv } from '../src/tts/speech-server.js';

/** Servidor de voz falso con la API de /v1/audio/speech: manda PCM en trozos impares. */
async function fakeSpeechServer(handler?: (body: Record<string, unknown>, res: http.ServerResponse) => void) {
  const seen: Array<{ body: Record<string, unknown>; auth: string | undefined }> = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      seen.push({ body, auth: req.headers.authorization });
      if (handler) return handler(body, res);
      res.writeHead(200, { 'Content-Type': 'audio/pcm' });
      res.write(Buffer.alloc(3, 1));
      setTimeout(() => res.end(Buffer.alloc(5, 2)), 10);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return { url: `http://127.0.0.1:${port}`, seen, close: () => new Promise<void>((r) => server.close(() => r())) };
}

describe('voz desde un servidor aparte (Kokoro-FastAPI u otro)', () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it('pide PCM con la voz elegida y entrega trozos de muestras enteras', async () => {
    const fake = await fakeSpeechServer();
    close = fake.close;
    const tts = new SpeechServerTTS({ url: `${fake.url}/`, voice: 'ef_dora', apiKey: 'clave' });
    const chunks: Buffer[] = [];
    const result = await tts.speak('  Hola, ¿cómo estás?  ', { rate: 1.1, onChunk: (c) => chunks.push(c.pcm) });
    expect(fake.seen[0]).toEqual({
      body: { model: 'kokoro', input: 'Hola, ¿cómo estás?', voice: 'ef_dora', response_format: 'pcm', stream: true, speed: 1.1 },
      auth: 'Bearer clave',
    });
    expect(chunks.every((c) => c.length % 2 === 0)).toBe(true);
    expect(result).toEqual({ sampleRate: 24000, bytes: 8, duration: 8 / 48000 });
  });

  it('cancela si se interrumpe y dice el error del servidor sin detalles', async () => {
    const slow = await fakeSpeechServer((_b, res) => {
      res.writeHead(200);
      res.write(Buffer.alloc(2));
    });
    close = slow.close;
    const controller = new AbortController();
    const tts = new SpeechServerTTS({ url: slow.url, voice: 'v' });
    const pending = tts.speak('hola', { signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });

    const failing = await fakeSpeechServer((_b, res) => {
      res.writeHead(500);
      res.end('traceback en /opt/secreto');
    });
    const err = await new SpeechServerTTS({ url: failing.url, voice: 'v' }).speak('hola').catch((e: Error) => e);
    expect(String(err)).toContain('500');
    expect(String(err)).not.toContain('secreto');
    await failing.close();
  });

  it('se elige con TTS_ENGINE y avisa si falta algo', () => {
    expect(speechServerFromEnv({})).toBeUndefined();
    expect(speechServerFromEnv({ TTS_ENGINE: 'speech-server' })).toEqual({ error: expect.stringContaining('TTS_URL') });
    expect(speechServerFromEnv({ TTS_ENGINE: 'speech-server', TTS_URL: 'http://kokoro:8880', TTS_VOICE: 'ef_dora' })).toMatchObject({
      url: 'http://kokoro:8880/',
      voice: 'ef_dora',
      sampleRate: 24000,
    });
    expect(speechServerFromEnv({ TTS_ENGINE: 'speech-server', TTS_URL: 'http://a:b@kokoro', TTS_VOICE: 'x' })).toHaveProperty('error');
    expect(speechServerFromEnv({ TTS_ENGINE: 'speech-server', TTS_URL: 'http://kokoro', TTS_VOICE: 'x', TTS_SAMPLE_RATE: '99' })).toHaveProperty('error');
  });
});
