/**
 * Checking that an MCP server can be used: it starts (a local command) or is reached (a URL),
 * answers `initialize`, and lists its tools — what a session would do first. Speaks just
 * enough of the protocol for that (JSON-RPC over stdio, streamable HTTP or the older SSE),
 * then ends: the process is stopped, the HTTP session closed.
 *
 * A server that wants a sign-in (401/403) is `auth`: the CLI signs in itself (Claude Code:
 * `/mcp`), so it is usable once that is done. WebSocket servers aren't checked (`unknown`).
 */

import { spawn } from 'child_process';
import * as os from 'os';

import { mcpTransportOf } from '../../../core/src/mcp.js';
import type { McpHealth, McpServerConfig } from '../../../core/src/messages.js';
import { MCP_PROBE_MAX_BUFFER, MCP_PROBE_TIMEOUT_MS, MCP_PROTOCOL_VERSION } from '../constants.js';

export type McpProbeResult = Omit<McpHealth, 'checkedAt'>;

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  result?: unknown;
  error?: { message?: string };
}

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'pixel-agents', version: process.env.PIXEL_AGENTS_VERSION ?? 'dev' },
  },
};
const INITIALIZED = { jsonrpc: '2.0', method: 'notifications/initialized' };
const LIST_TOOLS = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} };

/** `${VAR}` and `${VAR:-default}` filled from the environment, as the CLI fills them. */
export function expandEnv(value: string, env: NodeJS.ProcessEnv = process.env): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, name, fallback) => {
    const found = env[name as string];
    return found !== undefined && found !== '' ? found : ((fallback as string | undefined) ?? '');
  });
}

const expandMap = (map: Record<string, string> | undefined) =>
  Object.fromEntries(Object.entries(map ?? {}).map(([k, v]) => [k, expandEnv(v)]));

/** How many tools a tools/list answer names (0 for a server that has no tools). */
function toolCount(answer: JsonRpcMessage): number {
  const tools = (answer.result as { tools?: unknown } | undefined)?.tools;
  return Array.isArray(tools) ? tools.length : 0;
}

/** The end of what a process wrote to stderr, for the message. */
const tail = (text: string) => {
  const last = text.trim().split('\n').filter(Boolean).slice(-2).join(' ');
  return last ? ` ${last.slice(0, 300)}` : '';
};

/** Check `config`. Never rejects: a failure is an `error` result. */
export async function probeMcp(
  config: McpServerConfig,
  timeoutMs = MCP_PROBE_TIMEOUT_MS,
): Promise<McpProbeResult> {
  try {
    switch (mcpTransportOf(config)) {
      case 'stdio':
        return await probeStdio(config, timeoutMs);
      case 'http':
        return await probeHttp(config, timeoutMs);
      case 'sse':
        return await probeSse(config, timeoutMs);
      default:
        return { state: 'unknown', message: 'WebSocket servers are not checked by the office.' };
    }
  } catch (err) {
    if (err instanceof NeedsSignIn) return { state: 'auth', message: err.message };
    const message = err instanceof Error ? err.message : String(err);
    return {
      state: 'error',
      message: /abort/i.test(message) ? `No answer in ${timeoutMs / 1000} s.` : message,
    };
  }
}

class NeedsSignIn extends Error {
  constructor(status: number) {
    super(`It wants a sign-in (HTTP ${status}). Sign in from a Claude session: /mcp.`);
  }
}

/** A local server: started, spoken to on stdin/stdout one JSON message a line, then stopped. */
function probeStdio(config: McpServerConfig, timeoutMs: number): Promise<McpProbeResult> {
  return new Promise((resolve) => {
    const command = expandEnv(config.command ?? '');
    const child = spawn(
      command,
      (config.args ?? []).map((a) => expandEnv(a)),
      {
        cwd: os.homedir(),
        env: { ...process.env, ...expandMap(config.env) },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let stderr = '';
    let buffer = '';
    let settled = false;
    const finish = (result: McpProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.end();
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 1000).unref();
      resolve(result);
    };
    const timer = setTimeout(
      () =>
        finish({ state: 'error', message: `No answer in ${timeoutMs / 1000} s.${tail(stderr)}` }),
      timeoutMs,
    );
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
    child.stdin.on('error', () => {}); // a server that died: its exit says so
    child.on('error', (err: NodeJS.ErrnoException) =>
      finish({
        state: 'error',
        message: err.code === 'ENOENT' ? `Command not found: ${command}` : err.message,
      }),
    );
    child.on('exit', (code) =>
      finish({
        state: 'error',
        message: `It stopped (exit ${code}) before answering.${tail(stderr)}`,
      }),
    );
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        let message: JsonRpcMessage;
        try {
          message = JSON.parse(line) as JsonRpcMessage;
        } catch {
          continue; // a log line: not ours
        }
        if (message.id === 1) {
          if (message.error) {
            finish({ state: 'error', message: message.error.message ?? 'initialize failed' });
            return;
          }
          send(INITIALIZED);
          send(LIST_TOOLS);
        } else if (message.id === 2) {
          finish({ state: 'ok', tools: message.error ? 0 : toolCount(message) });
        }
      }
      if (buffer.length > MCP_PROBE_MAX_BUFFER) {
        buffer = '';
        finish({ state: 'error', message: 'It sent too much without a complete message.' });
      }
    });
    send(INITIALIZE);
  });
}

/** The events of a text/event-stream body, one at a time. */
async function* sseEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        let event = 'message';
        const data: string[] = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        }
        if (data.length > 0) yield { event, data: data.join('\n') };
      }
      if (buffer.length > MCP_PROBE_MAX_BUFFER) {
        throw new Error('It sent too much without a complete event.');
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

type SseEvents = AsyncGenerator<{ event: string; data: string }>;

/** The next event of `events` named `name` (read with next(): a `for await` that stops early
 *  would close the stream, and the SSE transport reads one stream for several answers). */
async function nextEvent(events: SseEvents, name: string): Promise<string> {
  for (;;) {
    const { value, done } = await events.next();
    if (done) throw new Error('The stream ended before the answer.');
    if (value.event === name) return value.data;
  }
}

/** The JSON-RPC answer with `id` in an event stream (the rest is skipped). */
async function answerIn(events: SseEvents, id: number): Promise<JsonRpcMessage> {
  for (;;) {
    const data = await nextEvent(events, 'message');
    try {
      const message = JSON.parse(data) as JsonRpcMessage;
      if (message.id === id) return message;
    } catch {
      // not JSON: skip
    }
  }
}

function checkStatus(res: Response): void {
  if (res.status === 401 || res.status === 403) throw new NeedsSignIn(res.status);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`.trim());
}

/** A remote server over streamable HTTP: each message a POST, the answer JSON or a stream. */
async function probeHttp(config: McpServerConfig, timeoutMs: number): Promise<McpProbeResult> {
  const url = expandEnv(config.url ?? '');
  const abort = AbortSignal.timeout(timeoutMs);
  const base = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...expandMap(config.headers),
  };
  let session: string | null = null;
  const post = async (message: { id?: number; method: string }) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        ...base,
        ...(session ? { 'mcp-session-id': session } : {}),
        ...(message.id === 1 ? {} : { 'mcp-protocol-version': MCP_PROTOCOL_VERSION }),
      },
      body: JSON.stringify(message),
      signal: abort,
    });
    checkStatus(res);
    session = res.headers.get('mcp-session-id') ?? session;
    if (message.id === undefined || !res.body) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
      return answerIn(sseEvents(res.body), message.id);
    }
    return (await res.json()) as JsonRpcMessage;
  };
  try {
    const init = await post(INITIALIZE);
    if (init?.error) return { state: 'error', message: init.error.message ?? 'initialize failed' };
    await post(INITIALIZED);
    const list = await post(LIST_TOOLS);
    return { state: 'ok', tools: list && !list.error ? toolCount(list) : 0 };
  } finally {
    if (session) {
      await fetch(url, {
        method: 'DELETE',
        headers: { ...base, 'mcp-session-id': session },
        signal: AbortSignal.timeout(2000),
      }).catch(() => {});
    }
  }
}

/** A remote server over the older SSE transport: a stream to listen on, an endpoint to post to. */
async function probeSse(config: McpServerConfig, timeoutMs: number): Promise<McpProbeResult> {
  const url = expandEnv(config.url ?? '');
  const headers = expandMap(config.headers);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { accept: 'text/event-stream', ...headers },
      signal: abort.signal,
    });
    checkStatus(res);
    if (!res.body) throw new Error('No event stream.');
    const events = sseEvents(res.body);
    const target = new URL((await nextEvent(events, 'endpoint')).trim(), url);
    // The configured headers may hold secrets: they go to the configured server only.
    if (target.origin !== new URL(url).origin) {
      throw new Error('It asked for messages to be sent to another origin.');
    }
    const post = async (message: object) => {
      const answer = await fetch(target, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(message),
        signal: abort.signal,
      });
      checkStatus(answer);
      await answer.body?.cancel().catch(() => {});
    };
    await post(INITIALIZE);
    const init = await answerIn(events, 1);
    if (init.error) return { state: 'error', message: init.error.message ?? 'initialize failed' };
    await post(INITIALIZED);
    await post(LIST_TOOLS);
    const list = await answerIn(events, 2);
    return { state: 'ok', tools: list.error ? 0 : toolCount(list) };
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}
