/**
 * Dictation: the browser records, this relays the audio to an OpenAI-compatible
 * speech-to-text service (whisper.cpp's server, VoiceMode's, OpenAI) and returns
 * the text. The server runs no model itself.
 *
 * Off unless PIXEL_AGENTS_STT_URL is set (e.g. http://host.docker.internal:2022/v1).
 * The operator picks the URL; nothing in a request can change it.
 */
import type { FastifyInstance } from 'fastify';

import { DICTATION_MAX_BYTES, DICTATION_TIMEOUT_MS } from './constants.js';
import type { PasswordGate } from './passwordGate.js';
import { hostAllowed } from './wsAuth.js';

export const DICTATION_PATH = '/api/dictation';

export interface DictationConfig {
  /** Base URL ending in /v1; the request goes to `<url>/audio/transcriptions`. */
  url: string;
  model: string;
  /** ISO code ("fr"); absent = let the service detect it. */
  language?: string;
  apiKey?: string;
}

export function dictationFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): DictationConfig | undefined {
  const url = env['PIXEL_AGENTS_STT_URL']?.trim().replace(/\/+$/, '');
  if (!url) return undefined;
  return {
    url,
    model: env['PIXEL_AGENTS_STT_MODEL']?.trim() || 'whisper-1',
    language: env['PIXEL_AGENTS_STT_LANGUAGE']?.trim() || undefined,
    apiKey: env['PIXEL_AGENTS_STT_API_KEY']?.trim() || undefined,
  };
}

export interface DictationRoutesOptions {
  allowedHostnames: ReadonlySet<string>;
  passwords?: PasswordGate;
  config?: DictationConfig;
}

export function registerDictationRoutes(app: FastifyInstance, options: DictationRoutesOptions) {
  const { passwords, config } = options;
  if (!passwords) return; // standalone only: the password gate is what authenticates

  void app.register(async (scope) => {
    // Raw WAV bytes, parsed only here and capped well above the 64 KB default.
    scope.addContentTypeParser(
      'audio/wav',
      { parseAs: 'buffer', bodyLimit: DICTATION_MAX_BYTES },
      (_request, body, done) => done(null, body),
    );
    scope.addHook('preHandler', async (request, reply) => {
      const live =
        hostAllowed(request.headers.host, options.allowedHostnames) &&
        passwords.session(request.headers.cookie);
      if (!live) return reply.code(401).send('password required');
    });

    scope.get(DICTATION_PATH, async () => ({ enabled: config !== undefined }));

    scope.post<{ Body: Buffer }>(
      DICTATION_PATH,
      { bodyLimit: DICTATION_MAX_BYTES },
      async (request, reply) => {
        if (!config)
          return reply.code(501).send({ error: 'dictation is not set up on this server' });
        if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
          return reply.code(400).send({ error: 'send a WAV recording as audio/wav' });
        }
        const form = new FormData();
        form.set(
          'file',
          new Blob([new Uint8Array(request.body)], { type: 'audio/wav' }),
          'speech.wav',
        );
        form.set('model', config.model);
        form.set('response_format', 'json');
        if (config.language) form.set('language', config.language);
        try {
          const res = await fetch(`${config.url}/audio/transcriptions`, {
            method: 'POST',
            body: form,
            headers: config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : undefined,
            signal: AbortSignal.timeout(DICTATION_TIMEOUT_MS),
          });
          if (!res.ok) throw new Error(`speech-to-text answered ${res.status}`);
          const { text } = (await res.json()) as { text?: unknown };
          return { text: typeof text === 'string' ? text.trim() : '' };
        } catch (err) {
          console.warn(
            `[Pixel Agents] Dictation failed: ${err instanceof Error ? err.message : err}`,
          );
          return reply.code(502).send({ error: 'the speech-to-text service did not answer' });
        }
      },
    );
  });
}
