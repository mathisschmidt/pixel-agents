#!/usr/bin/env node

/**
 * Standalone CLI entry point: `npx pixel-agents`
 *
 * Starts the Fastify server in standalone mode with SPA serving and WebSocket.
 * Loads all assets (PNGs -> SpriteData) on startup and caches in memory.
 * Each connecting WebSocket client receives the full state on webviewReady.
 */

import * as fs from 'fs';
import * as path from 'path';

import { AgentRuntime } from './agentRuntime.js';
import { AgentStateStore } from './agentStateStore.js';
import {
  buildAssetCache,
  loadAllFurniture,
  loadAllPets,
  loadExternalCharacters,
} from './assetReload.js';
import { migrateDirectoryDefaults } from './characterDirectories.js';
import { getCharacterProfiles, watchCharacterProfiles } from './characterProfilesPersistence.js';
import type { AssetCache, ReloadAssetsSideEffect } from './clientMessageHandler.js';
import { directoriesMessage, KEY_BYPASS_PERMISSIONS } from './clientMessageHandler.js';
import {
  getHooksConsent,
  getHooksEnabled,
  grantHooksConsent,
  readConfig,
} from './configPersistence.js';
import {
  DATA_DIR_ENV,
  DEFAULT_SLEEP_AFTER_MINUTES,
  LINEAR_API_KEY_ENV,
  LINEAR_TEAM_ENV,
  MAX_PORT,
  MIN_PORT,
  PTY_HOST_SCRIPT,
  SETUP_CODE_TTL_MS,
  TERMINAL_DISABLED_BY_FLAG_REASON,
  WILDCARD_HOSTNAMES,
} from './constants.js';
import { USAGE_POLL_INTERVAL_MS } from './constants.js';
import { dataDir, resolveDataDir, securePrivateDirs } from './dataDir.js';
import { FileStateAdapter } from './fileStateAdapter.js';
import { hostDirectory } from './hostDirectory.js';
import { McpLibrary } from './mcp/mcpLibrary.js';
import { AgentMonitor } from './monitor/monitor.js';
import { createSetupCode, passwordIsSet, resetAuth } from './passwordGate.js';
import {
  bundledProviderIds,
  copyHookScript,
  hookProviderById,
  hookProviders,
  launchProvider,
  selectHookProvider,
} from './providers/index.js';
import { QuitGuard, quitWarning } from './quitGuard.js';
import { watchRewards } from './rewards/rewards.js';
import { PixelAgentsServer } from './server.js';
import { linearRequest } from './taskBoard/linear/linearApi.js';
import { LinearTaskBoard } from './taskBoard/linear/linearBoard.js';
import { linearConfig } from './taskBoard/linear/linearConfig.js';
import { setRemoteTaskBoard, watchTasks } from './taskBoard/taskBoard.js';
import { TaskDispatcher } from './taskBoard/taskDispatcher.js';
import { linearTicketBrief } from './taskBoard/taskWriter.js';
import { terminalTaskDelivery } from './taskBoard/terminalTaskDelivery.js';
import { AgentSleepScheduler } from './terminal/agentSleep.js';
import {
  defaultPtyHostSocket,
  ptyHostLogFile,
  socketPathProblem,
} from './terminal/ptyHostProtocol.js';
import { PtySessionManager } from './terminal/ptySessionManager.js';
import { RemotePtySessions, startPtyHostProcess } from './terminal/remotePtySessions.js';
import {
  putAgentToSleep,
  reattachTerminalAgents,
  restoreSleepingAgents,
  setOfficeBrief,
  sleepForShutdown,
} from './terminal/standaloneAgentLauncher.js';
import type { TerminalSessions } from './terminal/terminalSessions.js';
import { pollUsage } from './usageLimits.js';
import { isLoopbackHost, normalizeHostname } from './wsAuth.js';

// ── Argument parsing ──────────────────────────────────────────

export interface CliArgs {
  /** Unset -> ephemeral (OS-assigned) port, so multiple standalone instances
   *  can run at once without a collision. --port picks a fixed one. */
  port?: number;
  host: string;
  /** False when --no-terminal was passed: the office only watches agents; the
   *  browser can neither launch them nor attach to their terminals. */
  terminal: boolean;
  /** --allowed-host names (repeatable): extra Host names, beyond loopback and a
   *  specific --host, that a browser may log in under --
   *  typically a reverse proxy's public name. See wsAuth.privilegedHostnames. */
  allowedHosts: string[];
  /** --tls-cert / --tls-key: PEM files; with both, the office is served over HTTPS. */
  tlsCert?: string;
  tlsKey?: string;
  /** --reset-auth: the recovery path for a forgotten password; then exit. */
  resetAuth: boolean;
  /** --pty-host (development only): keep the agents' terminals in a separate
   *  long-lived process, so restarting the server doesn't end them. */
  ptyHost: boolean;
  /** --pty-host-socket: where that process listens (default under ~/.pixel-agents). */
  ptyHostSocket?: string;
  /** --sleep-after <minutes>: how long an agent stays Done before its process is ended
   *  (it sleeps; its session stays). 0 = never. */
  sleepAfterMinutes: number;
  /** --provider <id>: the coding CLI the office runs its agents on (default claude). */
  providerId: string;
  /** --data-dir <path>: where the data is kept (default ~/.pixel-agents; see dataDir.ts). */
  dataDir?: string;
}

/** Thrown by parseArgs on an invalid --port. Kept separate from process.exit so
 *  the parsing logic stays a pure, unit-testable function -- main() is the only
 *  place that turns a bad argument into an exit code. */
export class CliArgsError extends Error {}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    host: '127.0.0.1',
    terminal: true,
    allowedHosts: [],
    resetAuth: false,
    ptyHost: false,
    sleepAfterMinutes: DEFAULT_SLEEP_AFTER_MINUTES,
    providerId: 'claude',
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' || argv[i] === '-p') {
      const raw = argv[i + 1];
      if (raw === undefined) {
        throw new CliArgsError(
          `Missing value for ${argv[i]}: expected an integer between ${MIN_PORT} and ${MAX_PORT}.`,
        );
      }
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < MIN_PORT || parsed > MAX_PORT) {
        throw new CliArgsError(
          `Invalid --port "${raw}": must be an integer between ${MIN_PORT} and ${MAX_PORT}.`,
        );
      }
      args.port = parsed;
      i++;
    } else if (argv[i] === '--host' && argv[i + 1]) {
      args.host = argv[i + 1];
      i++;
    } else if (argv[i] === '--allowed-host') {
      const raw = argv[i + 1];
      const name = normalizeHostname(raw);
      if (name === null || (WILDCARD_HOSTNAMES as readonly string[]).includes(name)) {
        throw new CliArgsError(
          raw === undefined
            ? 'Missing value for --allowed-host: expected a host name, e.g. my-mac.tailnet.ts.net.'
            : `Invalid --allowed-host "${raw}": expected a host name, e.g. my-mac.tailnet.ts.net.`,
        );
      }
      args.allowedHosts.push(raw as string);
      i++;
    } else if (argv[i] === '--tls-cert' || argv[i] === '--tls-key') {
      const raw = argv[i + 1];
      if (!raw || raw.startsWith('--')) {
        throw new CliArgsError(`Missing value for ${argv[i]}: expected a PEM file.`);
      }
      args[argv[i] === '--tls-cert' ? 'tlsCert' : 'tlsKey'] = path.resolve(raw);
      i++;
    } else if (argv[i] === '--reset-auth') {
      args.resetAuth = true;
    } else if (argv[i] === '--no-terminal') {
      args.terminal = false;
    } else if (argv[i] === '--pty-host') {
      args.ptyHost = true;
    } else if (argv[i] === '--pty-host-socket') {
      const raw = argv[i + 1];
      if (!raw) throw new CliArgsError('Missing value for --pty-host-socket: expected a path.');
      args.ptyHost = true;
      args.ptyHostSocket = path.resolve(raw);
      i++;
    } else if (argv[i] === '--data-dir') {
      const raw = argv[i + 1];
      if (!raw || raw.startsWith('--')) {
        throw new CliArgsError('--data-dir needs a folder: --data-dir ~/my-office');
      }
      args.dataDir = resolveDataDir(raw);
      i++;
    } else if (argv[i] === '--provider') {
      const raw = argv[i + 1];
      if (raw === undefined || !bundledProviderIds.includes(raw)) {
        throw new CliArgsError(
          `Invalid --provider "${raw ?? ''}": expected one of ${bundledProviderIds.join(', ')}.`,
        );
      }
      args.providerId = raw;
      i++;
    } else if (argv[i] === '--sleep-after') {
      const raw = argv[i + 1];
      const minutes = Number(raw);
      if (raw === undefined || !Number.isFinite(minutes) || minutes < 0) {
        throw new CliArgsError(
          `Invalid --sleep-after "${raw ?? ''}": expected minutes (0 = agents never sleep).`,
        );
      }
      args.sleepAfterMinutes = minutes;
      i++;
    } else if (argv[i] === '--help') {
      console.log(`Usage: pixel-agents [options]

Options:
  --port, -p <number>   Port to listen on (default: OS-assigned ephemeral port)
  --host <string>       Host to bind to (default: 127.0.0.1)
  --allowed-host <name> Also accept logins at this host name, e.g. a reverse
                        proxy's (Tailscale Serve). Repeatable. Without it, only
                        localhost and a specific --host are accepted
  --tls-cert <file>     Serve HTTPS with this certificate (PEM; with --tls-key).
  --tls-key <file>      Without them, another machine can only log in through a
                        TLS proxy running on this one
  --reset-auth          Forget the office's password and print a new setup
                        code, then exit. A running server notices at once
  --no-terminal         Disable the embedded terminal (watch agents only; no
                        launching or attaching from the browser)
  --pty-host            Development only: run agents' terminals in a separate
                        process that outlives the server, so restarting it
                        (e.g. to update it) leaves agents running
  --pty-host-socket <path>
                        That process's socket (implies --pty-host)
  --data-dir <path>     Keep the office's data (layout, characters, tasks, skills,
                        settings, agents) in this folder instead of ~/.pixel-agents
                        (also: the ${DATA_DIR_ENV} environment variable)
  --sleep-after <minutes>
                        Put an agent to sleep once it stays Done this long: its
                        process ends, its session stays, and it wakes for a task
                        or when pressed (default: ${DEFAULT_SLEEP_AFTER_MINUTES}; 0 = never)
  --provider <id>       The coding CLI the office runs its agents on: claude
                        (default) or copilot (GitHub Copilot CLI: no
                        Teammates)
  --help                Show this help message

Task board on Linear (environment, or linear.json in the data folder):
  ${LINEAR_API_KEY_ENV}
                        A Linear personal API key: the board is read from
                        and written to that Linear team
  ${LINEAR_TEAM_ENV}
                        The team, by key ("PIX") or name (default: the
                        workspace's only team)`);
      process.exit(0);
    }
  }
  if (!args.tlsCert !== !args.tlsKey) {
    throw new CliArgsError('--tls-cert and --tls-key go together.');
  }
  return args;
}

function printSetupCode(): void {
  console.log(
    `  Setup code: ${createSetupCode()}\n  Type it in the office to choose its password (valid ${SETUP_CODE_TTL_MS / 60_000} minutes, once; --reset-auth makes a new one).\n`,
  );
}

// ── Hooks consent ─────────────────────────────────────────────
// First-run consent is asked IN THE APP, not here: the server sends a
// hooksConsentRequest to logged-in connections during the
// webviewReady handshake (clientMessageHandler.ts), and the browser renders
// the dialog — the same UX the VS Code webview shows. The CLI itself never
// prompts; a headless run just starts without hooks until consent is granted
// through the UI. The one exception that needs no dialog is the silent-grant
// migration below (our hooks already installed by a pre-consent version).

/**
 * Copy the bundled hook script into ~/.pixel-agents/hooks/, reporting failure.
 *
 * Callers run this BEFORE installing the settings.json entries and abort when
 * it returns false: an entry whose command points at a missing script makes
 * Claude Code spawn a dead `node` process for every event, which is strictly
 * worse than no hooks at all.
 */
function copyHookScriptOrReport(packageRoot: string, context = ''): boolean {
  if (copyHookScript(packageRoot)) return true;
  console.error(`[Pixel Agents] Hooks NOT installed${context}: hook script missing.`);
  return false;
}

// ── Terminal status reporting ─────────────────────────────────

/**
 * Log one clear line about terminal availability, plus a security warning when
 * a working terminal is bound to a non-loopback address.
 *
 * The reason string matters: the most likely failure (npm >=11.16 gating
 * node-pty's install scripts, so it imports but can't spawn) is invisible
 * otherwise -- the user would just see a + Agent button that does nothing.
 *
 * Opting out with --no-terminal is not a failure, so it gets a quiet
 * confirmation instead of the reinstall hint, and skips the non-loopback shell
 * warning (there is no shell surface to warn about).
 */
function reportTerminalStatus(
  ptyManager: TerminalSessions,
  host: string,
  enabledByFlag: boolean,
): void {
  if (!enabledByFlag) {
    console.log(
      '[Pixel Agents] Terminal disabled (--no-terminal): agents can be watched but not launched from the browser.',
    );
    return;
  }

  if (!ptyManager.isAvailable()) {
    console.warn(
      `[Pixel Agents] Terminal disabled: ${ptyManager.unavailableReason()}\n` +
        `[Pixel Agents] The office still works; you just can't launch agents from the browser.\n` +
        `[Pixel Agents] To enable it, reinstall so the optional PTY module is present.`,
    );
    return;
  }

  console.log(`[Pixel Agents] Terminal enabled (via ${ptyManager.moduleId()})`);

  if (!isLoopbackHost(host)) {
    console.warn(
      `[Pixel Agents] WARNING: bound to ${host}, not loopback. The terminal is a shell:\n` +
        `[Pixel Agents] anyone who logs in can run commands as you. Another machine can only\n` +
        `[Pixel Agents] log in over HTTPS (--tls-cert / --tls-key). Behind a TLS proxy (e.g.\n` +
        `[Pixel Agents] Tailscale Serve), keep --host 127.0.0.1 and pass the proxy's name with\n` +
        `[Pixel Agents] --allowed-host instead.`,
    );
  }
}

// ── PTY host (development only) ───────────────────────────────

/** Connect to the PTY host, starting one (dist/pty-host.js) if none runs. */
async function connectPtyHost(distRoot: string, socketPath: string): Promise<RemotePtySessions> {
  const problem = socketPathProblem(socketPath);
  if (problem) throw new Error(problem);
  const sessions = await RemotePtySessions.connect({
    socketPath,
    startHost: () =>
      startPtyHostProcess(path.join(distRoot, PTY_HOST_SCRIPT), socketPath, ptyHostLogFile()),
  });
  const running = sessions.survivors().length;
  console.log(
    `[Pixel Agents] PTY host (pid ${sessions.hostPid}) on ${socketPath}: ${running} running terminal(s). ` +
      `Restarting this server leaves them running; stopping the host ends them.`,
  );
  return sessions;
}

/**
 * The terminals for agents this server launches. Construction is cheap -- the
 * native module is resolved (and probed) lazily on first use, so a user who
 * never opens a terminal never pays for it. With --no-terminal, a disabled
 * manager reports "unavailable" through the same plumbing (availability
 * broadcast, session route, launcher), so nothing downstream special-cases it.
 *
 * --pty-host (development only) moves them into a separate process that
 * outlives this one, so a restart leaves running agents alone. Throws when no
 * PTY host can be reached.
 */
async function openTerminalSessions(args: CliArgs, distRoot: string): Promise<TerminalSessions> {
  if (!args.terminal) return PtySessionManager.disabled(TERMINAL_DISABLED_BY_FLAG_REASON);
  if (args.ptyHost) {
    return connectPtyHost(distRoot, args.ptyHostSocket ?? defaultPtyHostSocket());
  }
  return new PtySessionManager();
}

// ── Main ──────────────────────────────────────────────────────

async function main(): Promise<void> {
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[Pixel Agents] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  if (args.resetAuth) {
    resetAuth();
    console.log('[Pixel Agents] Password removed.');
    printSetupCode();
    return;
  }
  // Before anything reads the data: every reader asks dataDir(), which reads this.
  if (args.dataDir) process.env[DATA_DIR_ENV] = args.dataDir;
  if (process.env[DATA_DIR_ENV]) console.log(`[Pixel Agents] Data folder: ${dataDir()}`);

  securePrivateDirs();

  // dist/ contains both the CLI bundle and the assets/ + webview/ directories
  const distRoot = __dirname;
  const packageRoot = path.dirname(distRoot);
  const staticDir = path.join(distRoot, 'webview');

  // ── Load assets on startup (same pipeline as VS Code extension) ──
  // External asset directories are merged at startup too, so directories added
  // in a previous session survive a restart. buildAssetCache is the shared
  // loader used by both the standalone server and the VS Code adapter.
  console.log('[Pixel Agents] Loading assets...');
  const assetCache: AssetCache = await buildAssetCache(
    distRoot,
    readConfig().externalAssetDirectories,
  );
  const profileCount = getCharacterProfiles().length;
  const charCount = assetCache.characters.characters.length;
  const petCount = assetCache.pets?.pets.length ?? 0;
  const furnitureCount = assetCache.furniture?.catalog.length ?? 0;
  console.log(
    `[Pixel Agents] Assets loaded: ${profileCount} character profiles, ${charCount} external characters, ${petCount} pets, ${furnitureCount} furniture items`,
  );

  // ── Store + adapter (shared settings + standalone-scoped agents/seats) ──
  const store = new AgentStateStore();
  const adapter = new FileStateAdapter({ namespace: 'standalone' });
  store.setAdapter(adapter);

  // Directories used to list "default characters": attach them to their characters, once.
  migrateDirectoryDefaults();
  // characters.json is shared with the VS Code surface (and hand-editable): follow it. A
  // Directory's characters are the profiles attached to it, so those go out again too.
  let terminals: TerminalSessions | undefined;
  const characterProfilesWatcher = watchCharacterProfiles(
    (message) => store.broadcast(message),
    store,
    () => store.broadcast(directoriesMessage({ store, ptyManager: terminals })),
  );
  // So is the task board, unless it lives in Linear: then one loop reads the team's tickets
  // every LINEAR_POLL_INTERVAL_MS for the whole office, and tasks.json is left alone.
  const linear = linearConfig();
  const linearBoard = linear
    ? new LinearTaskBoard({
        request: linearRequest(linear.apiKey),
        team: linear.team,
        store,
        broadcast: (message) => store.broadcast(message),
      })
    : undefined;
  if (linearBoard) {
    setRemoteTaskBoard(linearBoard);
    // Every agent the office starts learns how to read and comment on its ticket.
    setOfficeBrief(() => linearTicketBrief(packageRoot));
  }
  const tasksWatcher = watchTasks((message) => store.broadcast(message));
  const rewardsWatcher = watchRewards((message) => store.broadcast(message));

  // Read before anything starts: a wrong path stops here.
  let tls: { cert: Buffer; key: Buffer } | undefined;
  if (args.tlsCert && args.tlsKey) {
    try {
      tls = { cert: fs.readFileSync(args.tlsCert), key: fs.readFileSync(args.tlsKey) };
    } catch (err) {
      console.error(`[Pixel Agents] TLS: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  }

  // ── Create server ──
  const server = new PixelAgentsServer();

  // Terminals for agents this server launches.
  const ptyManager = await openTerminalSessions(args, distRoot).catch((err: unknown) => {
    console.error(`[Pixel Agents] --pty-host: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
  terminals = ptyManager;

  // The CLI this office runs on (the consent ask, the launches and the hook route follow it).
  selectHookProvider(args.providerId);
  const activeProvider = launchProvider();

  try {
    // Create runtime first (before server.start, so we can pass it in)
    const runtime = new AgentRuntime(store, activeProvider);

    // Agents whose terminals outlived the last server (--pty-host): back in
    // the office before any browser connects.
    const reattached = reattachTerminalAgents({
      store,
      runtime,
      ptyManager,
      provider: activeProvider,
    });
    if (reattached.length > 0) {
      console.log(`[Pixel Agents] Reattached ${reattached.length} running agent(s)`);
    }

    // Agents that were asleep when the last server stopped: back in the office, asleep.
    const launchDeps = { store, runtime, ptyManager, provider: activeProvider };
    const sleeping = restoreSleepingAgents(launchDeps);
    if (sleeping.length > 0) {
      console.log(`[Pixel Agents] ${sleeping.length} agent(s) back asleep`);
    }
    // The monitor: every agent's process and tokens, every project's tokens.
    const monitor = new AgentMonitor(store, activeProvider, () => ptyManager);
    // The MCP servers: Claude Code's global ones and the office's, each checked on demand,
    // and the ones the office's MCP_SERVER furniture show now and then.
    const mcp = new McpLibrary({
      registry: activeProvider.userMcps,
      broadcast: (message) => store.broadcast({ ...message }),
    });
    mcp.start();
    // Idle agents fall asleep: their process ends, their session stays.
    const sleepScheduler = new AgentSleepScheduler(
      store,
      (id) => putAgentToSleep(launchDeps, id),
      (id) => ptyManager.has(id),
      args.sleepAfterMinutes * 60_000,
    );

    // The task board hands its tasks to the agents whose characters have the role, typing
    // them into their terminals, and wakes an agent for a role nobody in the office has.
    const taskDispatcher = new TaskDispatcher(
      store,
      terminalTaskDelivery({
        store,
        runtime,
        ptyManager,
        provider: activeProvider,
        hostDirectories: () => [hostDirectory()],
        bypassPermissions: () => adapter.getSetting(KEY_BYPASS_PERMISSIONS, false),
      }),
    );
    // The dispatcher listens first, so the first board read from Linear reaches it.
    linearBoard?.start();

    // Wire hook events: HTTP POST -> runtime -> hookEventHandler -> agents
    server.onHookEvent((providerId, event) => {
      runtime.handleHookEvent(providerId, event);
    });

    // onSetHooksEnabled side effect: install/uninstall the named provider's
    // hooks when the user toggles in the UI (or answers the consent ask).
    // Captures config from the outer scope after server.start().
    let currentConfig: { port: number; token: string } | null = null;
    const onSetHooksEnabled = async (providerId: string, enabled: boolean): Promise<void> => {
      if (!currentConfig) return;
      const provider = hookProviderById(providerId);
      if (!provider) return; // unknown id: nothing to install into
      if (enabled) {
        // An explicit toggle in the UI IS the consent to modify the
        // provider's settings file. The bundled claude-hook.js script belongs
        // to the Claude provider alone; another provider's install must
        // neither copy it nor be blocked by it.
        grantHooksConsent(provider.id);
        if (
          provider.id === activeProvider.id &&
          !copyHookScriptOrReport(packageRoot, ' (user toggle)')
        ) {
          return;
        }
        try {
          await provider.installHooks(
            `http://127.0.0.1:${currentConfig.port}`,
            currentConfig.token,
          );
        } catch (err) {
          console.error(`[Pixel Agents] ${err instanceof Error ? err.message : String(err)}`);
          return;
        }
        console.log('[Pixel Agents] Hooks installed (user toggle)');
      } else {
        try {
          await provider.uninstallHooks();
          console.log('[Pixel Agents] Hooks uninstalled (user toggle)');
        } catch (err) {
          console.error(`[Pixel Agents] ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    };

    // onReloadAssets side effect: re-run the shared loaders (bundled + external
    // dirs) after an external-asset-directory change, then re-broadcast the
    // updated sprites to the requesting client. Mutates the assetCache object in
    // place so already-open sockets (which captured the same reference) and
    // future webviewReady handshakes both observe the new assets. Only
    // characters/pets/furniture can come from external dirs, so only those three
    // are reloaded and re-sent (mirrors the VS Code reload path).
    const onReloadAssets: ReloadAssetsSideEffect = async (send): Promise<void> => {
      const externalDirs = readConfig().externalAssetDirectories;
      const [characters, pets, furniture] = await Promise.all([
        loadExternalCharacters(externalDirs),
        loadAllPets(distRoot, externalDirs),
        loadAllFurniture(distRoot, externalDirs),
      ]);
      assetCache.characters = characters;
      assetCache.pets = pets;
      assetCache.furniture = furniture;
      send({ type: 'characterSpritesLoaded', characters: characters.characters });
      if (pets) {
        send({
          type: 'petSpritesLoaded',
          pets: pets.pets,
          petNames: pets.manifests.map((m) => m.name),
        });
      }
      if (furniture) {
        send({
          type: 'furnitureAssetsLoaded',
          catalog: furniture.catalog,
          sprites: Object.fromEntries(furniture.sprites),
        });
      }
      console.log('[Pixel Agents] Assets reloaded (external directory change)');
    };

    const config = await server.start({
      store,
      runtime,
      embedded: false,
      host: args.host,
      port: args.port,
      staticDir,
      assetCache,
      onSetHooksEnabled,
      onReloadAssets,
      ptyManager,
      monitor,
      mcp,
      packageRoot,
      allowedHosts: args.allowedHosts,
      tls,
    });
    currentConfig = { port: config.port, token: config.token };

    reportTerminalStatus(ptyManager, args.host, args.terminal);

    // An installed usage bridge runs the script from ~/.pixel-agents/hooks/:
    // bring it up to this version's copy.
    for (const provider of hookProviders) provider.usageBridge?.refreshScript(packageRoot);
    const askUsage = () =>
      void pollUsage(activeProvider, (message) => store.broadcast({ ...message }));
    askUsage();
    setInterval(askUsage, USAGE_POLL_INTERVAL_MS).unref();

    // Sync runtime refs with persisted settings BEFORE first scan tick. The
    // runtime's single hooksEnabled ref follows the Claude provider until the
    // scanners grow per-provider awareness alongside the Settings UI.
    runtime.hooksEnabled.current = getHooksEnabled(activeProvider.id);
    runtime.watchAllSessions.current = adapter.getSetting('pixel-agents.watchAllSessions', false);

    // Install hooks on startup if the persisted setting says so — gated on the
    // one-time consent to modify ~/.claude/settings.json.
    if (runtime.hooksEnabled.current) {
      let consent = getHooksConsent(activeProvider.id) === 'granted';
      if (!consent && (await activeProvider.areHooksInstalled())) {
        // Our hooks are already installed and already firing — a pre-consent
        // version put them there. Grant and continue with NO prompt: the
        // install below is the 14 -> 12 migration, and it only ever REDUCES
        // scope (it drops UserPromptSubmit and TaskCreated, the two events that
        // forwarded prompt text and were consumed by nothing). Asking would buy
        // this user no protection they do not already have, so they are not
        // asked. A fresh install still is, in full — in the browser UI, when a
        // logged-in client connects (clientMessageHandler's webviewReady).
        grantHooksConsent(activeProvider.id);
        consent = true;
      }
      if (!consent) {
        console.log(
          '[Pixel Agents] Hooks not installed: changing the CLI hook settings needs one-time approval — open the URL below to review and approve it.',
        );
      } else if (copyHookScriptOrReport(packageRoot)) {
        try {
          await activeProvider.installHooks(`http://127.0.0.1:${config.port}`, config.token);
          console.log('[Pixel Agents] Hooks installed');
        } catch (err) {
          console.error(`[Pixel Agents] ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } else {
      // Without this line, a persisted hooks-off makes startup skip the entire
      // consent/install flow with zero output — indistinguishable from a bug.
      console.log(
        '[Pixel Agents] Hooks disabled — enable "Instant Detection (Hooks)" in the UI settings to install them.',
      );
    }

    // Start scanning for external sessions (Claude running in user's terminal)
    const cwd = process.cwd();
    // Only a CLI whose transcripts the office reads has any to scan for.
    const dirs = activeProvider.sessionFilePattern ? activeProvider.getSessionDirs?.(cwd) : [];
    if (dirs && dirs[0]) {
      const projectDir = dirs[0];
      console.log(`[Pixel Agents] Scanning project dir: ${projectDir}`);
      runtime.startProjectScan(projectDir);
      runtime.startExternalScanning(projectDir);
      runtime.startStaleCheck();
    }

    // The URL the operator opens has to be REACHABLE (a wildcard bind address
    // is a bind target, not an address you can browse to).
    const displayHost =
      args.host === '0.0.0.0' || args.host === '::' || args.host === '' ? '127.0.0.1' : args.host;
    console.log(
      `\n  Pixel Agents server running at ${tls ? 'https' : 'http'}://${displayHost}:${config.webPort ?? config.port}/\n`,
    );
    if (!passwordIsSet()) printSetupCode();

    // ── Graceful shutdown ──
    // The agent sessions quitting would stop: the ones in this server's terminals (with the
    // PTY host they keep running).
    const sessionsToStop = () =>
      args.ptyHost ? 0 : [...store.keys()].filter((id) => ptyManager.has(id)).length;
    let shuttingDown = false;
    async function shutdown(): Promise<void> {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log('\nShutting down...');
      // Every office hears it before its socket drops, and says what it means.
      store.broadcast({ type: 'serverStopping', sessions: sessionsToStop() });
      // In process: kill child terminals and wait for them (each exit closes
      // its agent): exiting now would cancel the SIGKILL escalation and leave
      // a child that ignores SIGHUP orphaned on a dead server. With the PTY
      // host: just disconnect; the agents keep running.
      // The board first: terminals ending now must not wake agents to replace them. Their
      // tasks stay with them; the next server hands them back if they're gone for good.
      taskDispatcher.dispose();
      linearBoard?.dispose();
      tasksWatcher.dispose();
      rewardsWatcher.dispose();
      sleepScheduler.dispose();
      monitor.dispose();
      mcp.dispose();
      // In process, every agent falls asleep with its terminal: the saved list keeps them,
      // and the next server brings them back asleep, ready to wake. With the PTY host they
      // keep running, for the next server to reattach.
      if (!args.ptyHost) sleepForShutdown(launchDeps);
      await ptyManager.shutdown();
      characterProfilesWatcher.dispose();
      runtime.stop();
      server.stop();
      process.exit(0);
    }

    // Ctrl+C at the terminal warns first while sessions run (a second one quits); a signal
    // from a script or a supervisor (no terminal, or SIGTERM) quits at once.
    const quitGuard = new QuitGuard(sessionsToStop);
    process.on('SIGINT', () => {
      if (process.stdin.isTTY && !shuttingDown && quitGuard.press() === 'warn') {
        console.log(quitWarning(sessionsToStop()));
        return;
      }
      void shutdown();
    });
    process.on('SIGTERM', () => void shutdown());
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

// Only auto-run when this file is executed directly (`node dist/cli.js`), not
// when it's imported for its exports (e.g. `parseArgs` in tests) -- importing
// it unconditionally used to start a real server and install real Claude
// hooks as a side effect of module load.
if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
