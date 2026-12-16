import Fastify from 'fastify';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { afterEach, describe, expect, it } from 'vitest';

import { DICTATION_PATH, dictationFromEnv, registerDictationRoutes } from '../src/dictation.js';
import type { PasswordGate } from '../src/passwordGate.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

/** A fake OpenAI-compatible speech-to-text service that records what it got. */
async function fakeStt(status = 200) {
  const seen: { url?: string; auth?: string; body: string } = { body: '' };
  const server = http.createServer((req, res) => {
    seen.url = req.url;
    seen.auth = req.headers.authorization;
    req.on('data', (c: Buffer) => (seen.body += c.toString('latin1')));
    req.on('end', () => {
      res.statusCode = status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ text: ' bonjour le monde ' }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise((r) => server.close(() => r())));
  return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}

async function office(sttUrl: string | undefined) {
  const app = Fastify();
  const passwords = {
    session: (c?: string) => (c === 'ok' ? 'id' : null),
  } as unknown as PasswordGate;
  registerDictationRoutes(app, {
    allowedHostnames: new Set(['localhost']),
    passwords,
    config: sttUrl ? { url: sttUrl, model: 'whisper-1', language: 'fr', apiKey: 'k' } : undefined,
  });
  await app.ready();
  cleanups.push(() => app.close());
  return app;
}

const wav = Buffer.from('RIFFxxxxWAVEdata');
const post = (app: Awaited<ReturnType<typeof office>>, cookie?: string) =>
  app.inject({
    method: 'POST',
    url: DICTATION_PATH,
    headers: { host: 'localhost', 'content-type': 'audio/wav', ...(cookie ? { cookie } : {}) },
    payload: wav,
  });

describe('dictation', () => {
  it('is off without PIXEL_AGENTS_STT_URL and reads its settings from the environment', () => {
    expect(dictationFromEnv({})).toBeUndefined();
    expect(
      dictationFromEnv({
        PIXEL_AGENTS_STT_URL: 'http://h:2022/v1/',
        PIXEL_AGENTS_STT_LANGUAGE: 'fr',
      }),
    ).toEqual({ url: 'http://h:2022/v1', model: 'whisper-1', language: 'fr', apiKey: undefined });
  });

  it('refuses a request without a session', async () => {
    const stt = await fakeStt();
    expect((await post(await office(stt.url))).statusCode).toBe(401);
    expect(stt.seen.url).toBeUndefined();
  });

  it('relays the recording to the speech-to-text service and returns the text', async () => {
    const stt = await fakeStt();
    const res = await post(await office(stt.url), 'ok');
    expect(res.json()).toEqual({ text: 'bonjour le monde' });
    expect(stt.seen.url).toBe('/v1/audio/transcriptions');
    expect(stt.seen.auth).toBe('Bearer k');
    expect(stt.seen.body).toContain('RIFFxxxxWAVEdata');
    expect(stt.seen.body).toContain('whisper-1');
  });

  it('says so when it is not set up, and hides the upstream failure', async () => {
    expect((await post(await office(undefined), 'ok')).statusCode).toBe(501);
    const down = await fakeStt(500);
    expect((await post(await office(down.url), 'ok')).statusCode).toBe(502);
  });

  it('tells the browser whether dictation is on', async () => {
    const app = await office(undefined);
    const res = await app.inject({
      method: 'GET',
      url: DICTATION_PATH,
      headers: { host: 'localhost', cookie: 'ok' },
    });
    expect(res.json()).toEqual({ enabled: false });
  });
});
