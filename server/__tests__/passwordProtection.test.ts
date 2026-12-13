import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import {
  LOGIN_PATH,
  SETUP_PATH,
  WS_CLOSE_LOCKED,
  WS_CLOSE_SETUP,
} from '../../core/src/constants.js';
import type { SessionInfo } from '../../core/src/messages.js';
import { LOGIN_MAX_ATTEMPTS } from '../src/constants.js';

let tmpBase: string;

vi.mock('os', async () => {
  const actual = await vi.importActual<typeof import('os')>('os');
  return { ...actual, homedir: () => tmpBase };
});

const { SESSION_IDLE_MS, SESSION_MAX_AGE_MS } = await import('../src/constants.js');
const { PixelAgentsServer } = await import('../src/server.js');
const { AgentStateStore } = await import('../src/agentStateStore.js');
const { createSetupCode, resetAuth } = await import('../src/passwordGate.js');

const PASSWORD = 'correct horse battery';

interface Client {
  socket: WebSocket;
  messages: Array<Record<string, unknown>>;
  closed: Promise<number>;
}

describe('mandatory login', () => {
  let server: InstanceType<typeof PixelAgentsServer>;
  let store: InstanceType<typeof AgentStateStore>;
  let port: number;
  let token: string;
  const sockets: WebSocket[] = [];
  /** A terminal that exists for agent 1, recording what is typed into it. */
  const typed: string[] = [];
  const ptyManager = {
    enabled: true,
    isAvailable: () => true,
    has: () => false,
    get: () => ({
      onData: () => () => {},
      onExit: () => () => {},
      replay: async () => ({ data: 'SECRET SCREEN', cols: 80, rows: 24, seq: 0 }),
      write: (data: string) => typed.push(data),
      resize: () => {},
    }),
  };

  beforeEach(async () => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-pw-test-'));
    typed.length = 0;
    server = new PixelAgentsServer();
    store = new AgentStateStore();
    ({ port, token } = await server.start({
      embedded: false,
      store,
      ptyManager: ptyManager as never,
    }));
  });

  afterEach(() => {
    for (const socket of sockets) socket.terminate();
    sockets.length = 0;
    server.stop();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  });

  function open(
    route: string,
    cookie?: string,
    headers: Record<string, string> = {},
  ): Promise<Client> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${route}`, {
      headers: { ...(cookie ? { cookie } : {}), ...headers },
    });
    sockets.push(socket);
    const messages: Client['messages'] = [];
    socket.on('message', (data: Buffer) => messages.push(JSON.parse(data.toString())));
    const closed = new Promise<number>((resolve) => socket.on('close', resolve));
    return new Promise((resolve, reject) => {
      socket.on('open', () => resolve({ socket, messages, closed }));
      socket.on('error', reject);
    });
  }

  const send = (client: Client, message: object) => client.socket.send(JSON.stringify(message));
  const received = (client: Client, type: string) => client.messages.find((m) => m.type === type);

  function post(route: string, body: object, headers: Record<string, string> = {}) {
    return fetch(`http://127.0.0.1:${port}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  }
  const login = (password: string, headers?: Record<string, string>) =>
    post(LOGIN_PATH, { password }, headers);
  const setup = (code: string, password = PASSWORD) => post(SETUP_PATH, { code, password });

  function cookieOf(response: Response): string {
    expect(response.status).toBe(200);
    const header = response.headers.get('set-cookie') ?? '';
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Strict');
    return header.split(';')[0];
  }
  const choosePassword = async () => cookieOf(await setup(createSetupCode()));

  async function refusedEverywhere(code: number, cookie: string): Promise<void> {
    for (const route of [
      '/ws',
      `/ws?token=${token}`,
      '/terminal/1',
      `/terminal/1?token=${token}`,
    ]) {
      const visitor = await open(route, cookie);
      send(visitor, { type: 'webviewReady' });
      send(visitor, { type: 'input', data: 'rm -rf' });
      store.broadcast({ type: 'agentStatus', id: 1, status: 'active' });
      expect(await visitor.closed, route).toBe(route.startsWith('/ws') ? code : WS_CLOSE_LOCKED);
      expect(visitor.messages, route).toEqual([]);
    }
    expect(typed).toEqual([]);
  }

  it('gives nothing without a password, not even to the server token', async () => {
    await refusedEverywhere(WS_CLOSE_SETUP, 'pixel_agents_session=9999999999999.forged');
    expect((await login(PASSWORD)).status).toBe(401);
  });

  it('gives a locked visitor nothing once there is a password', async () => {
    await choosePassword();
    await refusedEverywhere(WS_CLOSE_LOCKED, 'pixel_agents_session=9999999999999.forged');
  });

  it('spends the setup code once, and refuses a wrong or expired one', async () => {
    const code = createSetupCode();
    expect((await setup('AAAA-AAAA-AAAA')).status).toBe(401);
    expect((await setup(code, 'short')).status).toBe(400);
    const file = path.join(tmpBase, '.pixel-agents', 'setup-code');
    expect(fs.readFileSync(file, 'utf-8')).not.toContain(code.replace(/-/g, ''));
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    // Typed in lower case, without the dashes.
    cookieOf(await setup(code.toLowerCase().replace(/-/g, '')));
    expect((await setup(code)).status).toBe(409);

    resetAuth();
    expect((await setup(code)).status).toBe(410);
    createSetupCode();
    const record = JSON.parse(fs.readFileSync(file, 'utf-8')) as { hash: string };
    fs.writeFileSync(file, JSON.stringify({ ...record, expiresAt: Date.now() - 1 }));
    expect((await setup(code)).status).toBe(410);
  });

  it('gives a logged-in browser the office and the terminal', async () => {
    const cookie = await choosePassword();
    const member = await open('/ws', cookie);
    send(member, { type: 'webviewReady' });
    await vi.waitFor(() => expect(received(member, 'passwordStatus')).toBeDefined());
    const terminal = await open('/terminal/1', cookie);
    await vi.waitFor(() => expect(received(terminal, 'replay')).toBeDefined());
  });

  it('refuses a session or a setup under an unlisted Host or a foreign Origin', async () => {
    const code = createSetupCode();
    const rebound = { origin: 'http://evil.example', host: 'evil.example' };
    expect((await setup(code)).status).toBe(200);
    const cookie = cookieOf(await login(PASSWORD));
    const visitor = await open('/ws', cookie, rebound);
    expect(await visitor.closed).toBe(WS_CLOSE_LOCKED);
    expect((await login(PASSWORD, { origin: 'http://evil.example' })).status).toBe(403);
  });

  it('changes the password only with the current one, ending every session', async () => {
    const cookie = await choosePassword();
    const member = await open('/ws', cookie);
    const terminal = await open('/terminal/1', cookie);
    const next = 'a different password';

    send(member, { type: 'setPassword', password: next, currentPassword: 'guess' });
    await vi.waitFor(() => expect(received(member, 'passwordStatus')).toHaveProperty('error'));
    expect((await login(PASSWORD)).status).toBe(200);

    send(member, { type: 'setPassword', password: next, currentPassword: PASSWORD });
    expect(await member.closed).toBe(WS_CLOSE_LOCKED);
    expect(await terminal.closed).toBe(WS_CLOSE_LOCKED);
    expect(await (await open('/ws', cookie)).closed).toBe(WS_CLOSE_LOCKED);
    expect((await login(next)).status).toBe(200);
    const file = path.join(tmpBase, '.pixel-agents', 'password');
    expect(fs.readFileSync(file, 'utf-8')).not.toContain(next);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('lists sessions by device and revokes them with the password, closing their sockets', async () => {
    const mine = await choosePassword();
    const phone = cookieOf(await login(PASSWORD, { 'user-agent': 'iPhone Safari/605' }));
    const laptop = cookieOf(await login(PASSWORD));
    const me = await open('/ws', mine);
    const other = await open('/ws', phone);
    const otherTerminal = await open('/terminal/1', phone);
    const third = await open('/ws', laptop);
    const file = path.join(tmpBase, '.pixel-agents', 'sessions');
    expect(fs.readFileSync(file, 'utf-8')).not.toContain(phone.split('=')[1]);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);

    const listed = () =>
      me.messages.filter((m) => m.type === 'sessionList').at(-1)?.sessions as SessionInfo[];
    send(me, { type: 'requestSessions' });
    await vi.waitFor(() => expect(listed()).toHaveLength(3));
    const phoneId = listed().find((s) => s.device === 'Safari on iPhone')!.id;

    send(me, { type: 'revokeSessions', password: 'guess', sessionId: phoneId });
    await vi.waitFor(() => expect(received(me, 'passwordStatus')).toHaveProperty('error'));
    send(me, { type: 'revokeSessions', password: PASSWORD, sessionId: phoneId });
    expect(await other.closed).toBe(WS_CLOSE_LOCKED);
    expect(await otherTerminal.closed).toBe(WS_CLOSE_LOCKED);
    await vi.waitFor(() => expect(listed()).toHaveLength(2));
    expect(await (await open('/ws', phone)).closed).toBe(WS_CLOSE_LOCKED);

    send(me, { type: 'revokeSessions', password: PASSWORD });
    expect(await third.closed).toBe(WS_CLOSE_LOCKED);
    await vi.waitFor(() => expect(listed()).toHaveLength(1));

    // Logging oneself out asks for no password.
    send(me, { type: 'revokeSessions', password: '', sessionId: listed()[0].id });
    expect(await me.closed).toBe(WS_CLOSE_LOCKED);
  });

  it('expires a session left idle, or too old', async () => {
    const cookie = await choosePassword();
    const file = path.join(tmpBase, '.pixel-agents', 'sessions');
    const record = fs.readFileSync(file, 'utf-8');
    const aged = (patch: object) =>
      fs.writeFileSync(
        file,
        JSON.stringify((JSON.parse(record) as object[]).map((s) => ({ ...s, ...patch }))),
      );
    for (const patch of [
      { lastSeenAt: Date.now() - SESSION_IDLE_MS - 1 },
      { createdAt: Date.now() - SESSION_MAX_AGE_MS - 1 },
    ]) {
      aged(patch);
      expect(await (await open('/ws', cookie)).closed).toBe(WS_CLOSE_LOCKED);
    }
    aged({});
    const member = await open('/ws', cookie);
    aged({ lastSeenAt: 0 });
    // The poll closes a socket whose session ran out.
    expect(await member.closed).toBe(WS_CLOSE_LOCKED);
  });

  it('notices a reset on the host, without a restart', async () => {
    const member = await open('/ws', await choosePassword());
    resetAuth();
    expect(await member.closed).toBe(WS_CLOSE_SETUP);
  });

  it('keeps hooks and the task command on the token, for this machine only', async () => {
    const bearer = { authorization: `Bearer ${token}` };
    const tasks = (headers: Record<string, string>) =>
      fetch(`http://127.0.0.1:${port}/api/tasks`, { headers });
    expect((await tasks({})).status).toBe(401);
    expect((await tasks(bearer)).status).toBe(200);
    expect((await tasks({ ...bearer, 'x-forwarded-for': '203.0.113.7' })).status).toBe(403);
    expect((await post('/api/hooks/claude', {}, { ...bearer, via: '1.1 proxy' })).status).toBe(403);
  });

  it('rate-limits failed logins, even parallel ones', async () => {
    await choosePassword();
    const statuses = await Promise.all(
      Array.from({ length: LOGIN_MAX_ATTEMPTS + 2 }, async () => (await login('guess')).status),
    );
    // The setup used one of the window's attempts.
    expect(statuses.filter((s) => s === 401)).toHaveLength(LOGIN_MAX_ATTEMPTS - 1);
    expect(statuses.filter((s) => s === 429)).toHaveLength(3);
    expect((await login(PASSWORD)).status).toBe(429);
  });
});
