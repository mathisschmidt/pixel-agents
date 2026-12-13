import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LOGIN_PATH, SETUP_PATH } from '../../core/src/constants.js';
import { LOGIN_MAX_ATTEMPTS, LOGIN_WINDOW_MS } from '../src/constants.js';

let tmpBase: string;

vi.mock('os', async () => {
  const actual = await vi.importActual<typeof import('os')>('os');
  return { ...actual, homedir: () => tmpBase };
});

const { PixelAgentsServer } = await import('../src/server.js');
const { AgentStateStore } = await import('../src/agentStateStore.js');
const { createSetupCode, PasswordGate } = await import('../src/passwordGate.js');
const { recentLogins } = await import('../src/loginLog.js');
const { isSameMachineRequest } = await import('../src/wsAuth.js');

const PASSWORD = 'correct horse battery';
const hasOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
}

function call(
  url: string,
  body?: object,
  headers: Record<string, string> = {},
  method = body ? 'POST' : 'GET',
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = (url.startsWith('https') ? https : http).request(
      url,
      {
        method,
        rejectUnauthorized: false,
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
      },
    );
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

describe('HTTPS and hardening', () => {
  let server: InstanceType<typeof PixelAgentsServer>;

  beforeEach(() => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-tls-test-'));
    server = new PixelAgentsServer();
  });

  afterEach(() => {
    vi.useRealTimers();
    server.stop();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  });

  const start = (tls?: { cert: Buffer; key: Buffer }) =>
    server.start({ embedded: false, store: new AgentStateStore(), tls });

  it('takes a password in clear only from this machine or a TLS proxy on it', async () => {
    const { port } = await start();
    const url = `http://127.0.0.1:${port}`;
    const setup = { code: createSetupCode(), password: PASSWORD };
    const proxied = { 'x-forwarded-for': '203.0.113.7' };
    expect((await call(url + SETUP_PATH, setup, proxied)).status).toBe(426);
    expect((await call(url + SETUP_PATH, setup)).status).toBe(200);

    const login = { password: PASSWORD };
    expect((await call(url + LOGIN_PATH, login, proxied)).status).toBe(426);
    const secure = await call(url + LOGIN_PATH, login, {
      ...proxied,
      'x-forwarded-proto': 'https',
    });
    expect(secure.status).toBe(200);
    expect(secure.headers['set-cookie']?.[0]).toContain('; Secure');
    expect(secure.headers['strict-transport-security']).toBeDefined();
    expect(recentLogins()[0]).toMatchObject({ ip: '203.0.113.7', ok: true, what: 'logged in' });

    expect(isSameMachineRequest('192.168.1.5', '192.168.1.5', {})).toBe(true);
    expect(isSameMachineRequest('192.168.1.9', '192.168.1.5', { host: 'localhost' })).toBe(false);
  });

  it('limits each client behind a proxy on its own, and logs the guesses', async () => {
    const { port } = await start();
    const url = `http://127.0.0.1:${port}`;
    await call(url + SETUP_PATH, { code: createSetupCode(), password: PASSWORD });
    const from = async (client: string, password: string) =>
      (
        await call(
          url + LOGIN_PATH,
          { password },
          { 'x-forwarded-for': client, 'x-forwarded-proto': 'https' },
        )
      ).status;
    for (let i = 0; i < LOGIN_MAX_ATTEMPTS; i++) expect(await from('203.0.113.7', 'x')).toBe(401);
    expect(await from('203.0.113.7', PASSWORD)).toBe(429);
    // A forged first hop changes nothing: the proxy's own entry, the last, counts.
    expect(await from('198.51.100.1, 203.0.113.7', PASSWORD)).toBe(429);
    expect(await from('198.51.100.1', PASSWORD)).toBe(200);
    expect(recentLogins().filter((l) => l.what === 'wrong password')).toHaveLength(
      LOGIN_MAX_ATTEMPTS,
    );
  });

  it('doubles the wait after every window used up', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const gate = new PasswordGate();
    const guess = () => gate.login('203.0.113.7', 'x');
    const exhaust = async () => {
      for (let i = 0; i < LOGIN_MAX_ATTEMPTS; i++) expect(await guess()).toBe('wrong');
      expect(await guess()).toBe('limited');
    };
    await exhaust();
    vi.advanceTimersByTime(LOGIN_WINDOW_MS);
    await exhaust();
    vi.advanceTimersByTime(LOGIN_WINDOW_MS);
    expect(await guess()).toBe('limited');
    vi.advanceTimersByTime(LOGIN_WINDOW_MS);
    expect(await guess()).toBe('wrong');
    gate.dispose();
  });

  it('sends the security headers and refuses a change from another origin', async () => {
    const { port, token } = await start();
    const url = `http://127.0.0.1:${port}`;
    const health = await call(`${url}/api/health`);
    expect(health.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(health.headers).toMatchObject({
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
    expect(health.headers['strict-transport-security']).toBeUndefined();
    expect(health.headers['access-control-allow-origin']).toBeUndefined();
    const foreign = { authorization: `Bearer ${token}`, origin: 'http://evil.example' };
    expect((await call(`${url}/api/tasks`, { title: 'x' }, foreign)).status).toBe(403);
    const huge = { password: 'x'.repeat(70_000) };
    expect((await call(url + LOGIN_PATH, huge)).status).toBe(413);
  });

  it.skipIf(!hasOpenssl)(
    "serves HTTPS, and plain HTTP on loopback for the host's scripts alone",
    async () => {
      const cert = path.join(tmpBase, 'cert.pem');
      const key = path.join(tmpBase, 'key.pem');
      execFileSync(
        'openssl',
        // prettier-ignore
        ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
         '-days', '1', '-subj', '/CN=localhost', '-keyout', key, '-out', cert],
        { stdio: 'ignore' },
      );
      const { port, webPort, token } = await start({
        cert: fs.readFileSync(cert),
        key: fs.readFileSync(key),
      });
      const web = `https://127.0.0.1:${webPort}`;
      const setup = { code: createSetupCode(), password: PASSWORD };
      const done = await call(web + SETUP_PATH, setup);
      expect(done.status).toBe(200);
      expect(done.headers['set-cookie']?.[0]).toContain('; Secure');

      const scripts = `http://127.0.0.1:${port}`;
      const bearer = { authorization: `Bearer ${token}` };
      expect((await call(`${scripts}/api/tasks`, undefined, bearer)).status).toBe(200);
      expect((await call(scripts + LOGIN_PATH, { password: PASSWORD })).status).toBe(404);
    },
  );
});
