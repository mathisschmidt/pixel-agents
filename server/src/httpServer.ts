import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Fastify from 'fastify';
import type { AddressInfo } from 'net';
import * as os from 'os';

import {
  LOGIN_PATH,
  PASSKEY_LOGIN_PATH,
  PASSKEY_OPTIONS_PATH,
  SETUP_PATH,
  WS_CLOSE_LOCKED,
  WS_CLOSE_SETUP,
} from '../../core/src/constants.js';
import { agentCreatedMessage } from './agentMessages.js';
import type { AgentRuntime } from './agentRuntime.js';
import type { AgentStateStore } from './agentStateStore.js';
import type {
  AssetCache,
  ReloadAssetsSideEffect,
  SecurityControls,
  SetHooksEnabledSideEffect,
} from './clientMessageHandler.js';
import { handleClientMessage } from './clientMessageHandler.js';
import {
  HOOK_API_PREFIX,
  HSTS_HEADER_VALUE,
  HTTP_REQUEST_TIMEOUT_MS,
  MAX_HOOK_BODY_SIZE,
  SECURITY_HEADERS,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_MS,
  TASK_AGENT_API_PATH,
  TASKS_API_PATH,
  USAGE_API_PREFIX,
  WS_CLOSE_FORBIDDEN_ORIGIN,
  WS_CLOSE_UNAUTHORIZED,
  WS_MAX_MESSAGE_BYTES,
} from './constants.js';
import { applyReportedContext } from './contextUsage.js';
import { dictationFromEnv, registerDictationRoutes } from './dictation.js';
import { recentLogins } from './loginLog.js';
import type { McpLibrary } from './mcp/mcpLibrary.js';
import type { AgentMonitor } from './monitor/monitor.js';
import { addPasskey, registrationOptions, type RelyingParty, relyingParty } from './passkeys.js';
import { PasswordGate } from './passwordGate.js';
import { hookProviderById } from './providers/index.js';
import { deviceName } from './sessionStore.js';
import { agentTicket, commentOnAgentTask, createTask, getTasks } from './taskBoard/taskBoard.js';
import { castRoles } from './taskBoard/taskWriter.js';
import { registerTerminalRoutes } from './terminal/terminalRoutes.js';
import type { TerminalSessions } from './terminal/terminalSessions.js';
import type { AgentState } from './types.js';
import { recordUsageReport, usageLimitsMessage } from './usageLimits.js';
import {
  bearerTokenValid,
  hostAllowed,
  isAllowedWebSocketOrigin,
  isDirectLocalRequest,
  isSameMachineRequest,
  privilegedHostnames,
} from './wsAuth.js';

/** Options for creating the HTTP + WebSocket server. */
export interface HttpServerOptions {
  /** true = VS Code embedded mode (ephemeral port, no static, quiet logging) */
  embedded: boolean;
  /** Host to bind to. Default: '127.0.0.1' */
  host?: string;
  /** Port to listen on. Default: 0 (auto-assign) */
  port?: number;
  /** Bearer auth token for hook and WebSocket endpoints */
  token: string;
  /** AgentStateStore for WebSocket broadcast piping */
  store: AgentStateStore;
  /** Shared agent lifecycle core (for toggle side effects + standalone restore). Optional in embedded mode. */
  runtime?: AgentRuntime;
  /** Path to SPA dist directory for static serving (standalone only) */
  staticDir?: string;
  /** Cached assets loaded at startup (standalone only) */
  assetCache?: AssetCache;
  /** Callback when a hook event is received */
  onHookEvent?: (providerId: string, event: Record<string, unknown>) => void;
  /** Invoked when setHooksEnabled is toggled via WebSocket. Standalone installs/uninstalls hooks here. */
  onSetHooksEnabled?: SetHooksEnabledSideEffect;
  /** Invoked when an external asset directory is added/removed. Standalone reloads + re-broadcasts assets here. */
  onReloadAssets?: ReloadAssetsSideEffect;
  /** PTY terminals for standalone-launched agents. Absent = terminal feature off
   *  (VS Code embedded mode, where the editor owns terminals). */
  ptyManager?: TerminalSessions;
  /** The monitor's snapshots (standalone). Absent = no monitor. */
  monitor?: AgentMonitor;
  /** The MCP servers (standalone). Absent = no MCP panel. */
  mcp?: McpLibrary;
  /** The package root holding dist/hooks/ (standalone), from which the Usage
   *  Bars toggle installs the status line bridge script. */
  packageRoot?: string;
  /** Extra Host names (beyond loopback and a specific bind address) a
   *  standalone browser may arrive under -- e.g. a reverse proxy's
   *  public name. See wsAuth.privilegedHostnames. */
  allowedHosts?: readonly string[];
  /** --tls-cert / --tls-key, read (standalone). */
  tls?: { cert: Buffer; key: Buffer };
}

/** Result of createHttpServer(). */
export interface HttpServerHandle {
  app: FastifyInstance;
  port: number;
  /** With TLS: the plain HTTP port on 127.0.0.1 the host's scripts post to. */
  localPort?: number;
}

const startTime = Date.now();

/**
 * Create a Fastify server with hook endpoint, health check, and WebSocket support.
 *
 * All Fastify-specific code lives in this file. The rest of the server layer is
 * framework-agnostic. If Fastify is ever replaced, only this file changes.
 */
export async function createHttpServer(options: HttpServerOptions): Promise<HttpServerHandle> {
  // With TLS, the second listener (below) closes with the server.
  let local: FastifyInstance | undefined;
  const app = Fastify({
    logger: !options.embedded,
    bodyLimit: MAX_HOOK_BODY_SIZE,
    requestTimeout: HTTP_REQUEST_TIMEOUT_MS,
    // X-Forwarded-For/-Proto count only from a proxy on this machine.
    trustProxy: 'loopback',
    ...(options.tls ? { https: options.tls } : {}),
  }) as FastifyInstance;

  if (!options.embedded) registerHardening(app);
  app.addHook('onClose', async () => local?.close());
  await app.register(fastifyWebsocket, { options: { maxPayload: WS_MAX_MESSAGE_BYTES } });

  // Static SPA serving (standalone mode only)
  if (!options.embedded && options.staticDir) {
    await app.register(fastifyStatic, {
      root: options.staticDir,
      prefix: '/',
    });
    // HTML5 history fallback: serve index.html for unmatched routes
    app.setNotFoundHandler((_req, reply) => {
      reply.sendFile('index.html');
    });
  }

  // ── Routes ──────────────────────────────────────────────────

  const host = options.host ?? '127.0.0.1';
  const allowedHostnames = privilegedHostnames(host, options.allowedHosts ?? []);

  // Password protection is standalone only: embedded already requires the token.
  const passwords = options.embedded ? undefined : new PasswordGate();
  if (passwords) {
    app.addHook('onClose', async () => passwords.dispose());
    registerAuthRoutes(app, passwords, allowedHostnames);
  }

  registerHealthRoute(app);
  registerHookRoute(app, options);
  registerUsageRoute(app, options);
  registerTaskRoutes(app, options);
  registerWebSocketRoute(app, options, allowedHostnames, passwords);
  registerTerminalRoutes(app, {
    allowedHostnames,
    ptyManager: options.ptyManager,
    passwords,
  });
  registerDictationRoutes(app, { allowedHostnames, passwords, config: dictationFromEnv() });

  // ── Listen ──────────────────────────────────────────────────

  await app.listen({ host, port: options.port ?? 0 });
  const address = app.server.address();
  const port = typeof address === 'object' ? (address?.port ?? 0) : 0;

  if (!options.tls) return { app, port };
  // The hook and task scripts speak plain HTTP to 127.0.0.1: a listener for them alone.
  local = Fastify({ bodyLimit: MAX_HOOK_BODY_SIZE });
  registerHealthRoute(local);
  registerHookRoute(local, options);
  registerUsageRoute(local, options);
  registerTaskRoutes(local, options);
  await local.listen({ host: '127.0.0.1', port: 0 });
  return { app, port, localPort: (local.server.address() as AddressInfo).port };
}

/** Response headers for every request, and no state change from another origin. */
function registerHardening(app: FastifyInstance): void {
  app.addHook('onRequest', async (request, reply) => {
    reply.headers(SECURITY_HEADERS);
    if (request.protocol === 'https') reply.header('strict-transport-security', HSTS_HEADER_VALUE);
    const reads = request.method === 'GET' || request.method === 'HEAD';
    if (!reads && !isAllowedWebSocketOrigin(request.headers.origin, request.headers.host)) {
      return reply.code(403).send('forbidden origin');
    }
  });
}

// ── Health ──────────────────────────────────────────────────────

function registerHealthRoute(app: FastifyInstance): void {
  app.get('/api/health', async () => ({
    status: 'ok',
    uptime: Math.floor((Date.now() - startTime) / 1000),
    pid: process.pid,
  }));
}

// ── Setup and login ────────────────────────────────────────────

function registerAuthRoutes(
  app: FastifyInstance,
  passwords: PasswordGate,
  allowedHostnames: ReadonlySet<string>,
): void {
  const body = (required: string[], optional: string[] = []) => ({
    schema: {
      body: {
        type: 'object',
        properties: Object.fromEntries(
          [...required, ...optional].map((f) => [f, { type: 'string' }]),
        ),
        required,
      },
    },
  });
  // Same-origin (registerHardening), under a listed name: no other page can guess
  // through a visitor's browser. And never a secret in clear over a network.
  const preHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    if (
      request.protocol !== 'https' &&
      !isSameMachineRequest(
        request.socket.remoteAddress,
        request.socket.localAddress,
        request.headers,
      )
    ) {
      return reply.code(426).send('HTTPS required');
    }
    if (!hostAllowed(request.headers.host, allowedHostnames)) {
      console.warn(
        `[Pixel Agents] Refused a login via Host "${request.headers.host ?? ''}": restart with --allowed-host <that name> to allow it.`,
      );
      return reply.code(403).send('host not allowed');
    }
  };
  const sendSession = (request: FastifyRequest, reply: FastifyReply, session: string) => {
    const secure = request.protocol === 'https' ? '; Secure' : '';
    reply.header(
      'set-cookie',
      `${SESSION_COOKIE_NAME}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MAX_AGE_MS / 1000}${secure}`,
    );
    return reply.send('ok');
  };

  app.post<{ Body: { password: string; code?: string } }>(
    LOGIN_PATH,
    { ...body(['password'], ['code']), preHandler },
    async (request, reply) => {
      const result = await passwords.login(
        request.ip,
        request.body.password,
        request.headers['user-agent'],
        request.body.code,
      );
      if (result === 'limited') return reply.code(429).send('too many attempts');
      if (result === 'wrong') return reply.code(401).send('wrong password');
      if (typeof result === 'string') return reply.code(401).send(result);
      return sendSession(request, reply, result.session);
    },
  );
  const passkeyParty = ({ headers }: FastifyRequest) =>
    relyingParty(headers.origin, headers.host, allowedHostnames);
  app.post(PASSKEY_OPTIONS_PATH, { preHandler }, async (request, reply) => {
    const rp = passkeyParty(request);
    if (!rp) return reply.code(400).send('no passkey at this address');
    return passwords.passkeyOptions(rp);
  });
  app.post<{ Body: { response: unknown } }>(
    PASSKEY_LOGIN_PATH,
    {
      schema: {
        body: {
          type: 'object',
          properties: { response: { type: 'object' } },
          required: ['response'],
        },
      },
      preHandler,
    },
    async (request, reply) => {
      const rp = passkeyParty(request);
      if (!rp) return reply.code(400).send('no passkey at this address');
      const result = await passwords.passkeyLogin(
        request.ip,
        rp,
        request.body.response,
        request.headers['user-agent'],
      );
      if (result === 'limited') return reply.code(429).send('too many attempts');
      if (result === 'wrong') return reply.code(401).send('passkey refused');
      return sendSession(request, reply, result.session);
    },
  );
  app.post<{ Body: { code: string; password: string } }>(
    SETUP_PATH,
    { ...body(['code', 'password']), preHandler },
    async (request, reply) => {
      const { code, password } = request.body;
      const result = await passwords.setup(
        request.ip,
        code,
        password,
        request.headers['user-agent'],
      );
      if (typeof result === 'object') return sendSession(request, reply, result.session);
      const status = { wrong: 401, limited: 429, expired: 410, invalid: 400, exists: 409 };
      return reply.code(status[result]).send(result);
    },
  );
}

// ── Hook Events ────────────────────────────────────────────────

function registerHookRoute(app: FastifyInstance, options: HttpServerOptions): void {
  app.post<{
    Params: { providerId: string };
    Body: Record<string, unknown>;
  }>(
    `${HOOK_API_PREFIX}/:providerId`,
    {
      preHandler: machineAuth(options),
      schema: {
        params: {
          type: 'object',
          properties: {
            providerId: { type: 'string', pattern: '^[a-z0-9-]+$' },
          },
          required: ['providerId'],
        },
      },
    },
    async (request, reply) => {
      const { providerId } = request.params;
      const event = request.body;

      if (event.session_id && event.hook_event_name) {
        options.onHookEvent?.(providerId, event);
      }

      reply.send('ok');
    },
  );
}

// ── Usage reports ──────────────────────────────────────────────

/** A provider's usage bridge reports the account's plan limits here. Stored,
 *  and passed on to the office when they moved (recordUsageReport). */
function registerUsageRoute(app: FastifyInstance, options: HttpServerOptions): void {
  app.post<{ Params: { providerId: string }; Body: unknown }>(
    `${USAGE_API_PREFIX}/:providerId`,
    {
      preHandler: machineAuth(options),
      schema: {
        params: {
          type: 'object',
          properties: { providerId: { type: 'string', pattern: '^[a-z0-9-]+$' } },
          required: ['providerId'],
        },
      },
    },
    async (request, reply) => {
      const provider = hookProviderById(request.params.providerId);
      if (provider && recordUsageReport(provider, request.body)) {
        options.store.broadcast({ ...usageLimitsMessage(provider.id) });
      }
      const context = provider?.usageBridge?.normalizeContext(request.body);
      if (context) applyReportedContext(options.store, context);
      reply.send('ok');
    },
  );
}

// ── Task board ─────────────────────────────────────────────────

/** Where scripts (the task writer's task command) list and add tasks. A task added here is
 *  broadcast like one added in an office, so every office and the dispatcher follow. */
function registerTaskRoutes(app: FastifyInstance, options: HttpServerOptions): void {
  app.get(TASKS_API_PATH, { preHandler: machineAuth(options) }, async () => ({
    tasks: getTasks(),
    roles: castRoles(),
  }));
  app.post<{ Body: unknown }>(
    TASKS_API_PATH,
    { preHandler: machineAuth(options) },
    async (request, reply) => {
      const task = await createTask((message) => options.store.broadcast(message), request.body);
      if (!task) {
        reply.code(400).send({
          error: 'a task needs a title, the board takes 500 at most, and Linear must accept it',
        });
        return;
      }
      reply.send({ task });
    },
  );
  // The task command's ticket and comment: the agent named in the path (its terminal's
  // PIXEL_AGENTS_AGENT_ID) reads its own ticket and comments on it; the key stays here.
  const agentIdOf = (raw: string): number | null =>
    /^\d{1,9}$/.test(raw) ? Number.parseInt(raw, 10) : null;
  app.get<{ Params: { agentId: string } }>(
    `${TASK_AGENT_API_PATH}/:agentId`,
    { preHandler: machineAuth(options) },
    async (request, reply) => {
      const id = agentIdOf(request.params.agentId);
      if (id === null) {
        reply.code(400).send({ error: 'not an agent id' });
        return;
      }
      const view = await agentTicket(id);
      if (!view) {
        reply.code(404).send({ error: `agent ${id} works no task` });
        return;
      }
      reply.send(view);
    },
  );
  app.post<{ Params: { agentId: string }; Body: unknown }>(
    `${TASK_AGENT_API_PATH}/:agentId/comments`,
    { preHandler: machineAuth(options) },
    async (request, reply) => {
      const id = agentIdOf(request.params.agentId);
      if (id === null) {
        reply.code(400).send({ error: 'not an agent id' });
        return;
      }
      const body = request.body as { body?: unknown } | null;
      const result = await commentOnAgentTask(id, body?.body);
      if (!result.ok) {
        reply.code(result.status).send({ error: result.error });
        return;
      }
      reply.send({ task: result.task, ...(result.url ? { url: result.url } : {}) });
    },
  );
}

// ── WebSocket ──────────────────────────────────────────────────

function registerWebSocketRoute(
  app: FastifyInstance,
  options: HttpServerOptions,
  allowedHostnames: ReadonlySet<string>,
  passwords: PasswordGate | undefined,
): void {
  app.get('/ws', { websocket: true }, (socket, request) => {
    // Embedded (VS Code) requires the Bearer token. Standalone requires a
    // same-origin handshake, an allowed Host and a session: without them the
    // client gets nothing at all, no snapshot and no broadcast.
    if (options.embedded) {
      if (!bearerTokenValid(request.headers.authorization, options.token)) {
        socket.close(WS_CLOSE_UNAUTHORIZED, 'unauthorized');
        return;
      }
    } else if (!isAllowedWebSocketOrigin(request.headers.origin, request.headers.host)) {
      socket.close(WS_CLOSE_FORBIDDEN_ORIGIN, 'forbidden origin');
      return;
    }
    const lock = () => {
      if (passwords?.version()) socket.close(WS_CLOSE_LOCKED, 'password required');
      else socket.close(WS_CLOSE_SETUP, 'setup required');
    };
    const session =
      passwords && hostAllowed(request.headers.host, allowedHostnames)
        ? passwords.session(request.headers.cookie)
        : null;
    if (passwords && !session) {
      lock();
      return;
    }

    const { store } = options;
    // Revoked, expired, or the password changed: the socket goes too.
    const offCheck = passwords?.onCheck((live) => {
      if (!live.has(session!)) lock();
    });
    const security =
      passwords && session
        ? sessionSecurity(
            passwords,
            session,
            request.ip,
            relyingParty(request.headers.origin, request.headers.host, allowedHostnames),
          )
        : undefined;

    // Pipe store events to WebSocket client
    const onAgentAdded = (id: number, agent: AgentState) => {
      safeSend(socket, agentCreatedMessage(id, agent));
    };

    const onAgentRemoved = (id: number) => {
      safeSend(socket, { type: 'agentClosed', id });
    };

    const onBroadcast = (message: Record<string, unknown>) => {
      safeSend(socket, message);
    };

    store.on('agentAdded', onAgentAdded);
    store.on('agentRemoved', onAgentRemoved);
    store.on('broadcast', onBroadcast);

    // Handle incoming client messages
    socket.on('message', (data: Buffer | string) => {
      // A closed (revoked) client may keep sending until its side answers.
      if (socket.readyState !== 1) return;
      // Ended since the handshake but not yet noticed by the poll.
      if (passwords && !passwords.touch(session!)) return;
      try {
        const msg = JSON.parse(data.toString()) as Record<string, unknown>;
        if (!options.embedded && msg.type) {
          console.log('[Pixel Agents] WS client message:', msg.type);
        }
        handleClientMessage(msg, (m) => safeSend(socket, m), {
          store,
          runtime: options.runtime,
          cache: options.assetCache ?? null,
          onSetHooksEnabled: options.onSetHooksEnabled,
          onReloadAssets: options.onReloadAssets,
          packageRoot: options.packageRoot,
          ptyManager: options.ptyManager,
          monitor: options.monitor,
          mcp: options.mcp,
          security,
        });
      } catch {
        // Malformed JSON, ignore
      }
    });

    socket.on('close', () => {
      store.off('agentAdded', onAgentAdded);
      store.off('agentRemoved', onAgentRemoved);
      store.off('broadcast', onBroadcast);
      offCheck?.();
    });
  });
}

/** What the Security dialog of one logged-in client may do. */
function sessionSecurity(
  passwords: PasswordGate,
  own: string,
  address: string,
  rp: RelyingParty | null,
): SecurityControls {
  // The secret this client is enrolling, until a code proves it.
  let enrolling: Buffer | undefined;
  // The challenge of the passkey this client is adding.
  let adding: string | undefined;
  return {
    beginPasskey: async (password) => {
      if (!rp) return { error: 'Passkeys need HTTPS, or the office opened at localhost.' };
      const error = await passwords.proves(address, password);
      if (error) return { error };
      const options = await registrationOptions(rp);
      adding = options.challenge;
      return { options: { ...options } };
    },
    addPasskey: async (name, response) => {
      const challenge = adding;
      // Spent whatever happens: one try per password proof.
      adding = undefined;
      if (!rp || !challenge) return 'Start adding the passkey again.';
      return addPasskey(rp, challenge, response, name);
    },
    removePasskey: (password, id) => passwords.removePasskey(address, password, id),
    passkeys: () =>
      passwords.passkeys().map(({ id, name, rpId, createdAt, lastUsedAt }) => ({
        id,
        name,
        host: rpId,
        createdAt,
        ...(lastUsedAt ? { lastUsedAt } : {}),
      })),
    beginTotp: async (password) => {
      const secret = await passwords.beginTotp(address, password);
      if ('error' in secret) return secret;
      enrolling = secret.bytes;
      const label = encodeURIComponent(`Pixel Agents:${os.hostname()}`);
      return {
        secret: secret.text,
        uri: `otpauth://totp/${label}?secret=${secret.text}&issuer=Pixel%20Agents`,
      };
    },
    enableTotp: (code) => {
      if (!enrolling) return { error: 'Start the setup again.' };
      const result = passwords.enableTotp(enrolling, code);
      if (Array.isArray(result)) enrolling = undefined;
      return result;
    },
    disableTotp: (password) => passwords.disableTotp(address, password),
    logins: recentLogins,
    recoveryCodesLeft: () => passwords.recoveryCodesLeft(),
    changePassword: (current, next) => passwords.change(address, current, next),
    revoke: (password, id) => passwords.revoke(address, own, password, id),
    sessions: () =>
      passwords
        .sessions()
        .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
        .map(({ id, userAgent, ip, createdAt, lastSeenAt }) => ({
          id,
          device: deviceName(userAgent),
          ip,
          createdAt,
          lastSeenAt,
          current: id === own,
        })),
  };
}

// ── Auth Helper ────────────────────────────────────────────────

/** The machine-to-machine routes: the Bearer token and, on a standalone server
 *  (which may sit behind a proxy), only from a process on this machine. */
function machineAuth({ token, embedded }: HttpServerOptions) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (!embedded && !isDirectLocalRequest(request.ip, request.headers)) {
      return reply.code(403).send('local requests only');
    }
    if (!bearerTokenValid(request.headers.authorization, token)) {
      return reply.code(401).send('unauthorized');
    }
  };
}

// ── Utilities ──────────────────────────────────────────────────

function safeSend(
  socket: { send: (data: string) => void; readyState: number },
  message: Record<string, unknown>,
): void {
  // WebSocket.OPEN = 1
  if (socket.readyState === 1) {
    socket.send(JSON.stringify(message));
  }
}
