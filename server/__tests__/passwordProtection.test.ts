import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';

import { LOGIN_PATH, WS_CLOSE_LOCKED } from '../../core/src/constants.js';
import { LOGIN_MAX_ATTEMPTS, WS_CLOSE_RECONNECT } from '../src/constants.js';

let tmpBase: string;

vi.mock('os', async () => {
  const actual = await vi.importActual<typeof import('os')>('os');
  return { ...actual, homedir: () => tmpBase };
});

const { PixelAgentsServer } = await import('../src/server.js');
const { AgentStateStore } = await import('../src/agentStateStore.js');
const { removePasswordFile } = await import('../src/passwordGate.js');

const PASSWORD = 'correct horse battery';

interface Client {
  socket: WebSocket;
  messages: Array<Record<string, unknown>>;
  closed: Promise<number>;
}

describe('password protection', () => {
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

  function open(route: string, cookie?: string): Promise<Client> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${route}`, {
      headers: cookie ? { cookie } : {},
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

  const admin = () => open(`/ws?token=${token}`);
  const send = (client: Client, message: object) => client.socket.send(JSON.stringify(message));
  const received = (client: Client, type: string) => client.messages.find((m) => m.type === type);

  /** Set the password over the admin socket, as the Settings modal does. */
  async function setPassword(client: Client, password: string): Promise<void> {
    client.messages.length = 0;
    send(client, { type: 'setPassword', password });
    await vi.waitFor(() =>
      expect(received(client, 'passwordStatus')).toMatchObject({ enabled: password !== '' }),
    );
  }

  function login(password: string, headers: Record<string, string> = {}) {
    return fetch(`http://127.0.0.1:${port}${LOGIN_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ password }),
    });
  }

  async function sessionCookie(): Promise<string> {
    const response = await login(PASSWORD);
    expect(response.status).toBe(200);
    const header = response.headers.get('set-cookie') ?? '';
    expect(header).toContain('HttpOnly');
    return header.split(';')[0];
  }

  it('leaves an office without a password watchable', async () => {
    const viewer = await open('/ws');
    send(viewer, { type: 'webviewReady' });
    await vi.waitFor(() =>
      expect(received(viewer, 'officeAccess')).toMatchObject({ readOnly: true }),
    );
    expect(received(viewer, 'passwordStatus')).toBeUndefined();
  });

  it('refuses a locked visitor on every channel', async () => {
    await setPassword(await admin(), PASSWORD);

    for (const route of ['/ws', '/ws?token=wrong', '/terminal/1', '/terminal/1?token=wrong']) {
      const visitor = await open(route, 'pixel_agents_session=9999999999999.forged');
      send(visitor, { type: 'webviewReady' });
      send(visitor, { type: 'input', data: 'rm -rf' });
      store.broadcast({ type: 'agentStatus', id: 1, status: 'active' });
      expect(await visitor.closed, route).toBe(WS_CLOSE_LOCKED);
      expect(visitor.messages, route).toEqual([]);
    }
    expect(typed).toEqual([]);
    expect((await fetch(`http://127.0.0.1:${port}/api/tasks`)).status).toBe(401);
    // Hooks and the task command carry the token and keep working.
    const tasks = await fetch(`http://127.0.0.1:${port}/api/tasks`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(tasks.status).toBe(200);
  });

  it('gives a logged-in visitor the office and terminal, but not the password', async () => {
    const owner = await admin();
    await setPassword(owner, PASSWORD);
    const cookie = await sessionCookie();

    const member = await open('/ws', cookie);
    send(member, { type: 'webviewReady' });
    await vi.waitFor(() =>
      expect(received(member, 'officeAccess')).toMatchObject({ readOnly: false }),
    );
    expect(received(member, 'passwordStatus')).toBeUndefined();
    const terminal = await open('/terminal/1', cookie);
    await vi.waitFor(() => expect(received(terminal, 'replay')).toBeDefined());

    send(member, { type: 'setPassword', password: '' });
    send(member, { type: 'setPassword', password: 'another password' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await login(PASSWORD)).status).toBe(200);
  });

  it('cuts connected clients and ends sessions when the password changes', async () => {
    const viewer = await open('/ws');
    const owner = await admin();
    await setPassword(owner, PASSWORD);
    expect(await viewer.closed).toBe(WS_CLOSE_LOCKED);

    const cookie = await sessionCookie();
    const member = await open('/ws', cookie);
    const terminal = await open('/terminal/1', cookie);
    await setPassword(owner, 'a different password');
    expect(await member.closed).toBe(WS_CLOSE_LOCKED);
    expect(await terminal.closed).toBe(WS_CLOSE_LOCKED);
    expect(await (await open('/ws', cookie)).closed).toBe(WS_CLOSE_LOCKED);
    expect(owner.socket.readyState).toBe(WebSocket.OPEN);
  });

  it('notices a password removed on the host, without a restart', async () => {
    const owner = await admin();
    await setPassword(owner, PASSWORD);
    const member = await open('/ws', await sessionCookie());

    expect(removePasswordFile()).toBe(true);

    expect(await member.closed).toBe(WS_CLOSE_RECONNECT);
    const viewer = await open('/ws');
    send(viewer, { type: 'webviewReady' });
    await vi.waitFor(() => expect(received(viewer, 'officeAccess')).toBeDefined());
  });

  it('stores only a hash, and refuses a short password', async () => {
    const owner = await admin();
    send(owner, { type: 'setPassword', password: 'short' });
    await vi.waitFor(() => expect(received(owner, 'passwordStatus')).toHaveProperty('error'));
    await setPassword(owner, PASSWORD);
    const file = path.join(tmpBase, '.pixel-agents', 'password');
    expect(fs.readFileSync(file, 'utf-8')).not.toContain(PASSWORD);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('rate-limits failed logins, even parallel ones, and refuses other origins', async () => {
    await setPassword(await admin(), PASSWORD);
    expect((await login(PASSWORD, { origin: 'http://evil.example' })).status).toBe(403);

    const statuses = await Promise.all(
      Array.from({ length: LOGIN_MAX_ATTEMPTS + 2 }, async () => (await login('guess')).status),
    );
    expect(statuses.filter((s) => s === 401)).toHaveLength(LOGIN_MAX_ATTEMPTS);
    expect(statuses.filter((s) => s === 429)).toHaveLength(2);
    expect((await login(PASSWORD)).status).toBe(429);
  });
});
