/**
 * Standalone agent launch: the PTY-backed counterpart to the VS Code adapter's
 * launchNewTerminal().
 *
 * This deliberately MIRRORS adapters/vscode/agentManager.ts rather than sharing
 * a core seam with it: that function imports `vscode` (so it can't move into
 * server/) and takes twelve positional dependencies, so unifying the two would
 * mean rewriting the whole VS Code lifecycle -- out of scope here and a certain
 * conflict with the sibling branches. What IS shared is the thing that matters:
 * both call provider.buildLaunchCommand(), so the launched command is identical.
 * Unifying the hosting is deferred (docs/design/standalone-terminal.md).
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { stripVTControlCharacters } from 'util';

import type { HookProvider, LaunchBrief } from '../../../core/src/provider.js';
import type { PersistedAgent } from '../../../core/src/schemas.js';
import { restoredAgentInit } from '../agentPersistence.js';
import type { AgentRuntime } from '../agentRuntime.js';
import { createAgentState } from '../agentState.js';
import type { AgentStateStore } from '../agentStateStore.js';
import { JSONL_POLL_INTERVAL_MS, TERMINAL_EARLY_EXIT_MS } from '../constants.js';
import { clearContextUsage } from '../contextUsage.js';
import { transcriptFile } from '../conversations.js';
import { directoryAt } from '../directories.js';
import { startFileWatching } from '../fileWatcher.js';
import { directoryNameFor, hostDirectory } from '../hostDirectory.js';
import { mcpBundleFor } from '../mcp/officeMcps.js';
import { assignPaletteIfNeeded, chooseLaunchLook, wearCharacter } from '../paletteAssigner.js';
import { skillBundleFor } from '../skills/skillLibrary.js';
import { clearAgentActivity } from '../timerManager.js';
import type { AgentState } from '../types.js';
import { agentTerminalEnv } from './terminalEnv.js';
import type { TerminalSession, TerminalSessions } from './terminalSessions.js';

/** What every agent the office starts is told and allowed besides its own brief (set at
 *  startup: on a Linear board, how to read and comment on its ticket). */
let officeBrief: (() => LaunchBrief | undefined) | undefined;

/** Set what every agent the office starts (launched, woken, started over) is told. */
export function setOfficeBrief(brief: (() => LaunchBrief | undefined) | undefined): void {
  officeBrief = brief;
}

/** `own` (a launch's purpose, the writer's) with the office's brief after it. */
function withOfficeBrief(own?: LaunchBrief): LaunchBrief | undefined {
  const office = officeBrief?.();
  if (!office) return own;
  if (!own) return office;
  return {
    instructions: `${own.instructions}\n\n${office.instructions}`,
    allowedCommands: [...(own.allowedCommands ?? []), ...(office.allowedCommands ?? [])],
  };
}

export interface LaunchStandaloneAgentDeps {
  store: AgentStateStore;
  runtime: AgentRuntime;
  ptyManager: TerminalSessions;
  provider: HookProvider;
}

export interface LaunchStandaloneAgentOptions {
  /** Path of the Directory to launch into. Defaults to the server's cwd, which
   *  is also the Directory standalone contributes as its host entry. */
  directoryPath?: string;
  /** Read from the host's persisted permission posture by the caller; never a
   *  per-launch choice made in the office. */
  bypassPermissions?: boolean;
  /** The character picked from the roster (a palette index). Absent, one of the
   *  Directory's own characters no agent wears, else a free global one. One character
   *  runs one session: a pick someone wears, or one attached to another Directory, is
   *  refused (a resume then wears another free character). */
  palette?: number;
  /** Told why, when the launch is refused (no free character it may wear). */
  onRefused?: (reason: string) => void;
  /** Resume this past session instead of starting a new one: same session
   *  id, same transcript (read from its end), and the seat its agent sat in
   *  when that one is free. */
  resume?: { sessionId: string; transcript: string; seatId?: string };
  /** What the agent is told and allowed, when it is launched for a purpose (the task
   *  board's writer). */
  brief?: LaunchBrief;
  /** The prompt the session starts on (a task the board hands a fresh agent). */
  prompt?: string;
  cols?: number;
  rows?: number;
}

/**
 * Spawn a Claude agent in a PTY and register it with the runtime.
 * Returns the new agent id, or null when the terminal is unavailable.
 */
export function launchStandaloneAgent(
  deps: LaunchStandaloneAgentDeps,
  options: LaunchStandaloneAgentOptions = {},
): number | null {
  const { store, runtime, ptyManager, provider } = deps;

  if (!ptyManager.isAvailable()) {
    console.error(`[Pixel Agents] Terminal: cannot launch -- ${ptyManager.unavailableReason()}`);
    return null;
  }

  const cwd = options.directoryPath ?? process.cwd();
  const sessionId = options.resume?.sessionId ?? crypto.randomUUID();

  if (!provider.buildLaunchCommand) {
    console.error('[Pixel Agents] Terminal: provider.buildLaunchCommand is not implemented');
    return null;
  }

  const dirs = provider.getSessionDirs?.(cwd) ?? [];
  if (dirs.length === 0) {
    console.error('[Pixel Agents] Terminal: provider returned no session dirs');
    return null;
  }
  // A resumed session's transcript is wherever the CLI filed it (under the
  // Directory's resolved path, when it was reached through a symlink).
  const jsonlFile = options.resume?.transcript ?? transcriptFile(provider, dirs[0], sessionId);
  const projectDir = path.dirname(jsonlFile);

  // The Directory launched into, if the cwd is one: its name and its own characters.
  const directory = directoryAt(cwd, [hostDirectory()]);
  // One character, one session: the look is settled before anything starts. A resumed
  // conversation wears the character picked when it is free here, else another.
  let look = chooseLaunchLook(store, { picked: options.palette, directory, directoryPath: cwd });
  if (!look.ok && options.resume) look = chooseLaunchLook(store, { directory, directoryPath: cwd });
  if (!look.ok) {
    console.log(`[Pixel Agents] Terminal: launch refused -- ${look.reason}`);
    options.onRefused?.(look.reason);
    return null;
  }

  const id = store.nextAgentId.current++;
  const agent = createAgentState({
    id,
    sessionId,
    // Not external: this server owns the process. External agents are the ones
    // adopted from someone else's terminal, and they're what the stale-check and
    // restore paths act on -- a PTY agent must be excluded from both.
    isExternal: false,
    projectDir,
    jsonlFile,
    // The character's origin label (and its Area-mapping key): the name of the
    // Directory it was launched into, as the user named it — so an entry called
    // "Side Project" labels its agents that, not "side-project", and the Areas
    // it was assigned in the modal actually match. Falls back to the basename
    // for a cwd that is no Directory at all.
    directoryName: directory?.name ?? directoryNameFor(cwd),
    providerId: provider.id,
    seatId: options.resume?.seatId,
    cwd,
  });
  if (options.resume) {
    // Its history is the past: replaying it would resurrect finished tools.
    try {
      agent.fileOffset = fs.statSync(agent.jsonlFile).size;
    } catch {
      // No transcript after all: read it from the start once it appears.
    }
  }

  // Server-side, like every other creation path: the palette rides the
  // agentCreated broadcast and is persisted with the agent, so a reload
  // restores the same character without the webview having to save it back.
  wearCharacter(agent, store, look.palette);

  // Built once the look is known: the character it wears brings its skills.
  const launch = provider.buildLaunchCommand(sessionId, cwd, {
    bypassPermissions: options.bypassPermissions,
    resume: options.resume !== undefined,
    brief: withOfficeBrief(options.brief),
    prompt: options.prompt,
    skillsDir: skillBundleFor(agent.palette),
    mcpConfig: mcpBundleFor(agent.palette),
  });

  let session;
  try {
    session = ptyManager.create({
      agentId: id,
      command: launch.command,
      args: launch.args,
      cwd,
      // The locale too (terminalEnv), here as well as in the PTY: a PTY host
      // started by an older server spawns with the env it is handed.
      env: agentTerminalEnv(provider, launch.env, id),
      cols: options.cols,
      rows: options.rows,
    });
  } catch (err) {
    // Roll the id back so a failed spawn doesn't burn an agent id.
    store.nextAgentId.current--;
    console.error(`[Pixel Agents] Terminal: spawn failed: ${String(err)}`);
    return null;
  }

  agent.startedAt = Date.now();
  admitTerminalAgent(deps, agent, session);
  // A fresh session starts with an empty context: a full gauge from the spawn on.
  // A resumed one keeps its gauge, read from its transcript.
  if (!options.resume) clearContextUsage(id, store);
  runtime.activeAgentId.current = id;
  store.persist();

  const pid = session.pid !== null ? ` (pid ${session.pid})` : '';
  const what = options.resume ? `resumed session ${sessionId}` : `spawned ${launch.command}`;
  console.log(`[Pixel Agents] Terminal: Agent ${id} - ${what}${pid} in ${cwd}`);
  return id;
}

/**
 * Bring back the agents whose terminals outlived the last server (only the
 * PTY host keeps them; in process there are none). Runs before the server
 * accepts connections, so the first office to connect already sees them —
 * and before anything persists, which would drop them from the saved list.
 *
 * Each agent is rebuilt from the saved list (team, look, spawns): shutting
 * down never empties it. Its transcript is read from its current end: what it
 * did while no server was watching is history, and replaying it would
 * resurrect finished tools.
 */
export function reattachTerminalAgents(deps: LaunchStandaloneAgentDeps): number[] {
  const { store, ptyManager } = deps;
  const saved = new Map(store.loadPersistedAgents().map((p) => [p.id, p]));
  const restored: number[] = [];

  for (const session of ptyManager.survivors()) {
    const id = session.agentId;
    // Never hand a new launch an id a live terminal still holds.
    if (id >= store.nextAgentId.current) store.nextAgentId.current = id + 1;
    if (store.has(id)) continue;
    const record = saved.get(id);
    if (!record) {
      console.warn(
        `[Pixel Agents] Terminal: Agent ${id} - running in the PTY host with no saved record; left out of the office.`,
      );
      continue;
    }

    // Restored from where the transcript really is: the finished-spawn check
    // must read the same file the agent will watch.
    const agent = createAgentState({
      ...restoredAgentInit(relocatedRecord(deps.provider, record)),
      isExternal: false,
      providerId: deps.provider.id,
    });
    try {
      agent.fileOffset = fs.statSync(agent.jsonlFile).size;
    } catch {
      // No transcript yet: it starts from the beginning once it appears.
    }
    assignPaletteIfNeeded(agent, store);
    admitTerminalAgent(deps, agent, session);
    restored.push(id);
    console.log(`[Pixel Agents] Terminal: Agent ${id} - reattached (pid ${session.pid})`);
  }

  if (restored.length > 0) store.persist();
  return restored;
}

/**
 * The saved record with its transcript where it really is, when that isn't
 * where the record says. Older servers saved the path under the Directory as
 * given, but the CLI files it under the symlink-resolved path, so such an
 * agent never got its transcript (and none of its sub-agents) watched. The
 * session id is a UUID, so the one `<sessionId>.jsonl` under the session roots
 * is its own. Returns the record itself when nothing moved.
 */
function relocatedRecord(provider: HookProvider, record: PersistedAgent): PersistedAgent {
  if (fs.existsSync(record.jsonlFile)) return record;
  const name = path.basename(record.jsonlFile);
  for (const root of provider.getAllSessionRoots?.() ?? []) {
    let dirs: string[];
    try {
      dirs = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const dir of dirs) {
      const file = path.join(root, dir, name);
      if (!fs.existsSync(file)) continue;
      console.log(`[Pixel Agents] Terminal: Agent ${record.id} - transcript found at ${file}`);
      return { ...record, jsonlFile: file, projectDir: path.dirname(file) };
    }
  }
  return record;
}

/** What every agent with a terminal gets, launched or reattached: a place in
 *  the office, its drawer tab, its removal when the process ends, and its
 *  transcript watched. */
function admitTerminalAgent(
  deps: LaunchStandaloneAgentDeps,
  agent: AgentState,
  session: TerminalSession,
): void {
  const { store, runtime } = deps;
  const id = agent.id;

  // Pre-register the expected JSONL so the project scanner doesn't mistake it
  // for a /clear file, exactly as the VS Code path does.
  runtime.knownJsonlFiles.add(agent.jsonlFile);
  store.set(id, agent);
  runtime.registerAgent(agent.sessionId, id);

  // Tell the UI a terminal exists for this agent, so the drawer opens a tab.
  // A separate message (rather than a field on agentCreated) keeps the protocol
  // change additive for the sibling branches.
  store.broadcast({ type: 'terminalSessionOpened', agentId: id });

  // The terminal closing is this surface's equivalent of VS Code's
  // "terminal closed -> clean up orphan" pass in fileWatcher.
  const startedAt = Date.now();
  session.onExit((exit) => {
    // A woken agent runs in a newer terminal: this one's end is old news.
    const current = deps.ptyManager.get(id);
    if (current && current !== session) return;
    console.log(`[Pixel Agents] Terminal: Agent ${id} - exited (code ${exit.exitCode})`);
    if (Date.now() - startedAt < TERMINAL_EARLY_EXIT_MS && !store.get(id)?.asleep) {
      void logLastOutput(id, session);
    }
    store.broadcast({ type: 'terminalSessionClosed', agentId: id, exitCode: exit.exitCode });
    // A sleeping agent's process was ended on purpose: the agent stays.
    if (store.has(id) && !store.get(id)?.asleep) {
      runtime.unregisterAgent(agent.sessionId);
      runtime.closeAgent(id);
    }
  });

  startJsonlPoll(deps, id, agent);
}

/** A CLI that dies at once (not installed, an unknown flag) takes its error with the drawer
 *  tab: put what it last showed in the server's log. */
async function logLastOutput(id: number, session: TerminalSession): Promise<void> {
  const { data } = await session.replay();
  const text = stripVTControlCharacters(data.replace(/\x1b\[\d*C/g, ' ')).trim();
  console.warn(`[Pixel Agents] Terminal: Agent ${id} - stopped right after starting:\n${text}`);
}

/**
 * Wait for the session's JSONL to appear, then start watching it.
 *
 * Hooks (the default) already route by sessionId, so this is what backfills tool
 * content and keeps hooks-off standalone working at all. Unlike the VS Code
 * path this does NOT implement /resume reassignment: a launch either names a
 * fresh --session-id or --resume's an existing one, so the transcript is
 * known up front either way.
 */
function startJsonlPoll(deps: LaunchStandaloneAgentDeps, id: number, agent: AgentState): void {
  const { store, runtime } = deps;
  let pollCount = 0;

  const timer = setInterval(() => {
    pollCount++;
    try {
      if (!fs.existsSync(agent.jsonlFile)) {
        if (pollCount === 10) {
          console.warn(
            `[Pixel Agents] Terminal: Agent ${id} - JSONL not found after 10s. Expected: ${agent.jsonlFile}`,
          );
        }
        return;
      }
      clearInterval(timer);
      runtime.jsonlPollTimers.delete(id);
      // The agent may have been closed while we waited.
      if (!store.has(id)) return;
      console.log(
        `[Pixel Agents] Terminal: Agent ${id} - found JSONL ${path.basename(agent.jsonlFile)}`,
      );
      startFileWatching(
        id,
        agent.jsonlFile,
        store,
        runtime.fileWatchers,
        runtime.pollingTimers,
        runtime.waitingTimers,
        runtime.permissionTimers,
      );
    } catch {
      // File may not exist yet, or vanished mid-check; keep polling.
    }
  }, JSONL_POLL_INTERVAL_MS);

  runtime.jsonlPollTimers.set(id, timer);
}

// ── Sleep and wake ───────────────────────────────────────────

/**
 * Put an agent to sleep: mark it asleep, stop following its transcript, and end its
 * process. Its character, card and session stay: waking resumes the session. False when
 * there is nothing to end (no terminal of ours, or already asleep).
 */
export function putAgentToSleep(deps: LaunchStandaloneAgentDeps, id: number): boolean {
  const { store, runtime, ptyManager } = deps;
  const agent = store.get(id);
  if (!agent || agent.asleep || !ptyManager.has(id)) return false;
  agent.asleep = true;
  agent.startedAt = undefined;
  agent.isWaiting = false;
  agent.turnActive = false;
  runtime.pauseAgent(id);
  store.persist();
  store.broadcast({ type: 'agentAsleep', id, asleep: true });
  ptyManager.dispose(id);
  console.log(`[Pixel Agents] Terminal: Agent ${id} - asleep (session ${agent.sessionId} kept)`);
  return true;
}

/**
 * Wake a sleeping agent: its session resumes in a new terminal, in the directory it was
 * launched in, under the same id (same character, seat and card). `prompt` (a task) is
 * the first thing the resumed session reads. False when it can't (not asleep, no terminal,
 * no launch command); it then stays asleep.
 */
export function wakeAgent(
  deps: LaunchStandaloneAgentDeps,
  id: number,
  options: { prompt?: string; bypassPermissions?: boolean } = {},
): boolean {
  const { store, ptyManager, provider } = deps;
  const agent = store.get(id);
  if (!agent?.asleep || !ptyManager.isAvailable()) return false;
  const cwd = agent.cwd ?? process.cwd();
  const launch = provider.buildLaunchCommand?.(agent.sessionId, cwd, {
    bypassPermissions: options.bypassPermissions,
    resume: true,
    brief: withOfficeBrief(),
    prompt: options.prompt,
    skillsDir: skillBundleFor(agent.palette),
    mcpConfig: mcpBundleFor(agent.palette),
  });
  if (!launch) return false;
  // What it did before it slept is history: read the transcript from its end.
  try {
    agent.fileOffset = fs.statSync(agent.jsonlFile).size;
  } catch {
    agent.fileOffset = 0;
  }
  agent.lineBuffer = '';
  let session;
  try {
    session = ptyManager.create({
      agentId: id,
      command: launch.command,
      args: launch.args,
      cwd,
      env: agentTerminalEnv(provider, launch.env, id),
    });
  } catch (err) {
    console.error(`[Pixel Agents] Terminal: Agent ${id} - could not wake: ${String(err)}`);
    return false;
  }
  agent.asleep = false;
  agent.startedAt = Date.now();
  admitTerminalAgent(deps, agent, session);
  store.persist();
  store.broadcast({ type: 'agentAsleep', id, asleep: false });
  console.log(`[Pixel Agents] Terminal: Agent ${id} - woke up (resumed ${agent.sessionId})`);
  return true;
}

/**
 * Start an agent over: its process ends and a fresh session (a new session id, an empty
 * context) starts in the same Directory, under the same id, so it keeps its character, seat,
 * card, roles and skills (gathered again, so a skill given since comes along). What its old
 * session was doing ends with it: its tools, sub-agents and teammates; the old transcript
 * stays a past conversation, never adopted again. Asleep, it wakes on the fresh session.
 * `agentSessionReset` tells the office and the task board (its task goes back to To do).
 * False when it can't (not a terminal of ours, a teammate, no launch command); a session
 * that would not start leaves it asleep on its old one.
 */
export function resetAgentSession(
  deps: LaunchStandaloneAgentDeps,
  id: number,
  options: { bypassPermissions?: boolean } = {},
): boolean {
  const { store, runtime, ptyManager, provider } = deps;
  const agent = store.get(id);
  if (!agent || agent.leadAgentId !== undefined || !ptyManager.isAvailable()) return false;
  if (!agent.asleep && !ptyManager.has(id)) return false;
  const cwd = agent.cwd ?? process.cwd();
  const dir = provider.getSessionDirs?.(cwd)?.[0];
  if (!dir || !provider.buildLaunchCommand) return false;
  // Its process ends the way sleep ends it (the agent stays), then a new one starts.
  if (!agent.asleep) putAgentToSleep(deps, id);
  const sessionId = crypto.randomUUID();
  const launch = provider.buildLaunchCommand(sessionId, cwd, {
    bypassPermissions: options.bypassPermissions,
    brief: withOfficeBrief(),
    skillsDir: skillBundleFor(agent.palette),
    mcpConfig: mcpBundleFor(agent.palette),
  });
  let session;
  try {
    session = ptyManager.create({
      agentId: id,
      command: launch.command,
      args: launch.args,
      cwd,
      env: agentTerminalEnv(provider, launch.env, id),
    });
  } catch (err) {
    console.error(`[Pixel Agents] Terminal: Agent ${id} - could not start over: ${String(err)}`);
    return false;
  }
  // The old session is history: what it ran stops showing, its file is never re-adopted.
  const previous = agent.sessionId;
  runtime.dismissalTracker.permanentlyDismiss(agent.jsonlFile);
  runtime.removeTeammates(id);
  agent.backgroundSpawns.clear();
  clearAgentActivity(agent, id, store, runtime.permissionTimers);
  agent.turnActive = false;
  agent.sessionId = sessionId;
  agent.jsonlFile = transcriptFile(provider, dir, sessionId);
  agent.projectDir = path.dirname(agent.jsonlFile);
  agent.fileOffset = 0;
  agent.lineBuffer = '';
  agent.asleep = false;
  agent.startedAt = Date.now();
  admitTerminalAgent(deps, agent, session);
  clearContextUsage(id, store);
  store.persist();
  store.broadcast({ type: 'agentAsleep', id, asleep: false });
  store.broadcast({ type: 'agentSessionReset', id });
  console.log(`[Pixel Agents] Terminal: Agent ${id} - started over (${previous} -> ${sessionId})`);
  return true;
}

/**
 * Bring back the agents that were asleep when the last server stopped: in the office with
 * their character and seat, no process, ready to wake. Runs before anything persists, like
 * reattachTerminalAgents (whose survivors it leaves alone).
 */
export function restoreSleepingAgents(deps: LaunchStandaloneAgentDeps): number[] {
  const { store } = deps;
  const restored: number[] = [];
  for (const record of store.loadPersistedAgents()) {
    if (!record.asleep || record.isExternal || record.leadAgentId !== undefined) continue;
    if (store.has(record.id)) continue;
    if (record.id >= store.nextAgentId.current) store.nextAgentId.current = record.id + 1;
    const agent = createAgentState({
      ...restoredAgentInit(relocatedRecord(deps.provider, record)),
      isExternal: false,
      providerId: deps.provider.id,
      asleep: true,
    });
    assignPaletteIfNeeded(agent, store);
    store.set(agent.id, agent);
    restored.push(agent.id);
  }
  if (restored.length > 0) store.persist();
  return restored;
}

/** The server is stopping with its terminals: every agent it runs falls asleep first, so
 *  the next server brings them back asleep instead of forgetting them. */
export function sleepForShutdown(deps: LaunchStandaloneAgentDeps): void {
  const { store, ptyManager } = deps;
  for (const [id, agent] of store) {
    if (agent.asleep || !ptyManager.has(id)) continue;
    agent.asleep = true;
    agent.startedAt = undefined;
  }
  store.persist();
}
