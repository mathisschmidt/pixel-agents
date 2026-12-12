import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StateAdapter } from '../../core/src/adapter.js';
import { DEFAULT_CHARACTER_PROFILES } from '../../core/src/defaultCharacterProfiles.js';
import type { HookProvider } from '../../core/src/provider.js';
import type { PersistedAgent } from '../../core/src/schemas.js';
import { AgentRuntime } from '../src/agentRuntime.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { writeCharacterProfiles } from '../src/characterProfilesPersistence.js';
import { getCharacterProfiles } from '../src/characterProfilesStore.js';
import { JSONL_POLL_INTERVAL_MS } from '../src/constants.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import { getRewards, rewardCharacter } from '../src/rewards/rewards.js';
import type { IPty, PtyModule, PtySpawnOptions } from '../src/terminal/ptyModule.js';
import { PtySessionManager } from '../src/terminal/ptySessionManager.js';
import {
  launchStandaloneAgent,
  putAgentToSleep,
  resetAgentSession,
  restoreSleepingAgents,
  sleepForShutdown,
  wakeAgent,
} from '../src/terminal/standaloneAgentLauncher.js';
import { sessionMarkersUnset } from '../src/terminal/terminalEnv.js';

/**
 * launchStandaloneAgent is the standalone counterpart of the VS Code adapter's
 * launchNewTerminal: it must register a store agent, spawn the provider's
 * launch command in a PTY, and clean everything up when that process exits.
 * These tests drive it with a REAL AgentRuntime + AgentStateStore (the launcher
 * mutates runtime maps directly, so faking them would just restate the
 * implementation) and a fake PTY module (spawning real processes would be slow
 * and platform-dependent -- see ptySessionManager.test.ts).
 */

class FakePty implements IPty {
  readonly pid = 4242;
  killSignals: Array<string | undefined> = [];
  private exitListener: ((e: { exitCode: number; signal?: number }) => void) | null = null;

  onData(): void {}
  onExit(listener: (e: { exitCode: number; signal?: number }) => void): void {
    this.exitListener = listener;
  }
  write(): void {}
  resize(): void {}
  kill(signal?: string): void {
    this.killSignals.push(signal);
  }

  /** Test driver: simulate the process exiting on its own. */
  exit(exitCode = 0): void {
    this.exitListener?.({ exitCode });
  }
}

interface PtyHarness {
  manager: PtySessionManager;
  spawned: FakePty[];
  spawnArgs: Array<{ file: string; args: string[]; options: PtySpawnOptions }>;
}

function workingPtyManager(): PtyHarness {
  const spawned: FakePty[] = [];
  const spawnArgs: PtyHarness['spawnArgs'] = [];
  const module: PtyModule = {
    spawn: (file, args, options) => {
      spawnArgs.push({ file, args, options });
      const pty = new FakePty();
      spawned.push(pty);
      return pty;
    },
  };
  const manager = new PtySessionManager(() => ({ module, moduleId: 'fake-pty', reason: null }));
  return { manager, spawned, spawnArgs };
}

describe('launchStandaloneAgent', () => {
  let tempDir: string;
  let projectDir: string;
  let store: AgentStateStore;
  let runtime: AgentRuntime;
  let broadcasts: Array<Record<string, unknown>>;

  /** Real Claude provider with only the session-dir lookup redirected into the
   *  test's temp dir, so buildLaunchCommand stays the production one and the
   *  test asserts the actual launched command shape. */
  function provider(overrides: Partial<HookProvider> = {}): HookProvider {
    return { ...claudeProvider, getSessionDirs: () => [projectDir], ...overrides };
  }

  function launch(harness: PtyHarness, options = {}): number | null {
    return launchStandaloneAgent(
      { store, runtime, ptyManager: harness.manager, provider: provider() },
      options,
    );
  }

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-launcher-test-'));
    projectDir = path.join(tempDir, 'project-sessions');
    fs.mkdirSync(projectDir, { recursive: true });
    store = new AgentStateStore();
    runtime = new AgentRuntime(store, claudeProvider);
    broadcasts = [];
    store.on('broadcast', (message) => broadcasts.push(message));
  });

  afterEach(() => {
    vi.useRealTimers();
    runtime.dispose();
    store.dispose();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // ── Successful launch ────────────────────────────────────────

  it('resumes a past session: same id, --resume, its transcript read from the end, its old seat asked for', () => {
    const harness = workingPtyManager();
    const sessionId = '0b8a701c-400d-41ea-801f-40de5e070a8d';
    const transcript = path.join(projectDir, `${sessionId}.jsonl`);
    fs.writeFileSync(transcript, '{"type":"user"}\n{"type":"assistant"}\n');

    const id = launch(harness, {
      directoryPath: tempDir,
      palette: 3,
      resume: { sessionId, transcript, seatId: 'chair-7' },
    });

    const agent = store.get(id!);
    expect(agent?.sessionId).toBe(sessionId);
    expect(agent?.jsonlFile).toBe(transcript);
    expect(agent?.fileOffset).toBe(fs.statSync(transcript).size);
    expect(agent?.seatId).toBe('chair-7');
    expect(agent?.palette).toBe(3);
    expect(harness.spawnArgs[0].args).toEqual(['--resume', sessionId]);
  });

  it('a fresh launch reports an empty context (a full gauge) at once; a resume does not', () => {
    const harness = workingPtyManager();
    const id = launch(harness, { directoryPath: tempDir });
    expect(broadcasts).toContainEqual(
      expect.objectContaining({ type: 'agentContextUsage', id, contextTokens: 0 }),
    );
    expect(store.get(id!)?.contextReported).toBe(true);

    broadcasts.length = 0;
    const sessionId = '0b8a701c-400d-41ea-801f-40de5e070a8d';
    const transcript = path.join(projectDir, `${sessionId}.jsonl`);
    fs.writeFileSync(transcript, '{"type":"user"}\n');
    launch(harness, { directoryPath: tempDir, resume: { sessionId, transcript } });
    expect(broadcasts.some((m) => m.type === 'agentContextUsage')).toBe(false);
  });

  it('spawns the provider launch command in a PTY and registers the agent', () => {
    const harness = workingPtyManager();
    const cwd = path.join(tempDir, 'workspace');
    fs.mkdirSync(cwd);

    const id = launch(harness, { directoryPath: cwd });

    expect(id).toBe(1);
    const agent = store.get(1);
    expect(agent).toBeDefined();
    expect(agent?.isExternal).toBe(false);
    expect(agent?.projectDir).toBe(projectDir);
    expect(agent?.providerId).toBe(claudeProvider.id);
    expect(agent?.jsonlFile).toBe(path.join(projectDir, `${agent?.sessionId}.jsonl`));
    // Palette is assigned server-side like every other creation path, so the
    // agentCreated broadcast carries it and a reload restores the same look
    // without the webview having to persist a client-side pick.
    expect(agent?.palette).toBeTypeOf('number');
    expect(agent?.repeat).toBeTypeOf('number');

    // The real claude launch command, spawned in the requested cwd.

    expect(harness.spawnArgs).toHaveLength(1);
    expect(harness.spawnArgs[0].file).toBe('claude');
    expect(harness.spawnArgs[0].args).toEqual(['--session-id', agent?.sessionId]);
    expect(harness.spawnArgs[0].options.cwd).toBe(cwd);
    expect(harness.manager.has(1)).toBe(true);

    // Pre-registered so the project scanner won't mistake the new JSONL for /clear.
    expect(runtime.knownJsonlFiles.has(agent!.jsonlFile)).toBe(true);
    expect(runtime.activeAgentId.current).toBe(1);

    // The UI learns a terminal exists so the drawer opens a tab.
    expect(broadcasts).toContainEqual({ type: 'terminalSessionOpened', agentId: 1 });
  });

  it("never hands a launched agent the office's own CLI session markers", () => {
    // A server started from inside a Claude Code session inherits that
    // session's markers; passed on, the agent's CLI believes it is a child
    // session and saves no transcript (which the office reads).
    const markers = {
      CLAUDECODE: '1',
      CLAUDE_PID: '123',
      CLAUDE_EFFORT: 'high',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_EXECPATH: '/x/claude',
      CLAUDE_CODE_CHILD_SESSION: '1',
      CLAUDE_CODE_SESSION_ID: 'abc',
      CLAUDE_CODE_SESSION_ATTENDED: '1',
      CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/s',
      CLAUDE_CODE_MESSAGING_TOKEN: 't',
    };
    const kept = {
      ANTHROPIC_MODEL: 'opus',
      CLAUDE_CODE_USE_BEDROCK: '1',
      PIXEL_TEST_KEPT: 'yes',
    };
    for (const [key, value] of Object.entries({ ...markers, ...kept })) vi.stubEnv(key, value);
    try {
      const harness = workingPtyManager();
      launch(harness);
      const env = harness.spawnArgs[0].options.env as Record<string, string>;
      for (const key of Object.keys(markers)) expect(env[key], key).toBeUndefined();
      for (const [key, value] of Object.entries(kept)) expect(env[key], key).toBe(value);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('VS Code unsets the same markers in the terminals it creates', () => {
    expect(
      sessionMarkersUnset(claudeProvider, {
        CLAUDECODE: '1',
        CLAUDE_CODE_SESSION_ID: 'abc',
        ANTHROPIC_API_KEY: 'k',
        PATH: '/bin',
      }),
    ).toEqual({ CLAUDECODE: null, CLAUDE_CODE_SESSION_ID: null });
  });

  it('refuses a picked character already at work: one character, one session', () => {
    const harness = workingPtyManager();
    const reasons: string[] = [];

    launch(harness, { palette: 2 });
    const second = launch(harness, { palette: 2, onRefused: (r: string) => reasons.push(r) });

    expect(second).toBeNull();
    expect(store.size).toBe(1);
    expect(store.nextAgentId.current).toBe(2);
    expect(harness.spawnArgs).toHaveLength(1);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/already at work/);
  });

  it('with every character at work, a launch is refused instead of dressing a copy', () => {
    const harness = workingPtyManager();
    const count = DEFAULT_CHARACTER_PROFILES.length;
    for (let i = 0; i < count; i++) expect(launch(harness)).toBe(i + 1);
    const palettes = [...store.values()].map((a) => a.palette).sort();
    expect(palettes).toEqual(Array.from({ length: count }, (_, i) => i));
    expect([...store.values()].every((a) => a.repeat === 0)).toBe(true);

    const reasons: string[] = [];
    expect(launch(harness, { onRefused: (r: string) => reasons.push(r) })).toBeNull();
    expect(reasons[0]).toMatch(/Every character/);
  });

  it('a resumed conversation whose character is at work wears another free one', () => {
    const harness = workingPtyManager();
    launch(harness, { palette: 3 });
    const sessionId = '0b8a701c-400d-41ea-801f-40de5e070a8d';
    const transcript = path.join(projectDir, `${sessionId}.jsonl`);
    fs.writeFileSync(transcript, '{"type":"user"}\n');

    const id = launch(harness, { palette: 3, resume: { sessionId, transcript } });

    expect(id).toBe(2);
    expect(store.get(2)?.palette).not.toBe(3);
    expect(store.get(2)?.repeat).toBe(0);
  });

  it("launches a Directory's own characters first, never another Directory's", () => {
    const home = process.env.HOME;
    const projectHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-launch-projects-'));
    process.env.HOME = projectHome;
    try {
      const other = path.join(tempDir, 'other');
      fs.mkdirSync(other);
      const cast = DEFAULT_CHARACTER_PROFILES.map((p, i) =>
        i === 4 ? { ...p, directory: tempDir } : i === 0 ? p : { ...p, directory: other },
      );
      expect(writeCharacterProfiles(cast)).toBe(true);
      const harness = workingPtyManager();
      const reasons: string[] = [];
      const onRefused = (r: string) => reasons.push(r);

      expect(launch(harness, { directoryPath: tempDir })).toBe(1);
      expect(store.get(1)?.palette).toBe(4); // its own
      expect(launch(harness, { directoryPath: tempDir })).toBe(2);
      expect(store.get(2)?.palette).toBe(0); // then the global one
      expect(launch(harness, { directoryPath: tempDir, onRefused })).toBeNull();
      expect(launch(harness, { directoryPath: tempDir, palette: 2, onRefused })).toBeNull();
      expect(reasons[0]).toMatch(/Every character/);
      expect(reasons[1]).toMatch(/belongs to/);
    } finally {
      process.env.HOME = home;
      fs.rmSync(projectHome, { recursive: true, force: true });
    }
  });

  it('ignores a picked character that is not in the roster', () => {
    const harness = workingPtyManager();

    launch(harness, { palette: 999 });

    const palette = store.get(1)?.palette;
    expect(palette).toBeTypeOf('number');
    expect(palette).not.toBe(999);
  });

  it('passes bypassPermissions through to the launch command', () => {
    const harness = workingPtyManager();

    launch(harness, { bypassPermissions: true });

    expect(harness.spawnArgs[0].args).toContain('--dangerously-skip-permissions');
  });

  // ── Refusal paths (each must leave the store and id counter untouched) ──

  it('returns null without burning an agent id when the terminal is unavailable', () => {
    const manager = PtySessionManager.disabled('no terminal in this test');

    const id = launchStandaloneAgent({ store, runtime, ptyManager: manager, provider: provider() });

    expect(id).toBeNull();
    expect(store.size).toBe(0);
    expect(store.nextAgentId.current).toBe(1);
    expect(broadcasts).toHaveLength(0);
  });

  it('returns null when the provider cannot build a launch command', () => {
    const harness = workingPtyManager();

    const id = launchStandaloneAgent(
      {
        store,
        runtime,
        ptyManager: harness.manager,
        provider: provider({ buildLaunchCommand: undefined }),
      },
      {},
    );

    expect(id).toBeNull();
    expect(store.size).toBe(0);
    expect(harness.spawnArgs).toHaveLength(0);
  });

  it('returns null when the provider returns no session dirs', () => {
    const harness = workingPtyManager();

    const id = launchStandaloneAgent(
      {
        store,
        runtime,
        ptyManager: harness.manager,
        provider: provider({ getSessionDirs: () => [] }),
      },
      {},
    );

    expect(id).toBeNull();
    expect(store.size).toBe(0);
    expect(harness.spawnArgs).toHaveLength(0);
  });

  it('rolls back the agent id when the PTY spawn throws', () => {
    const module: PtyModule = {
      spawn: () => {
        throw new Error('posix_spawnp failed');
      },
    };
    const manager = new PtySessionManager(() => ({ module, moduleId: 'fake-pty', reason: null }));

    const id = launchStandaloneAgent({ store, runtime, ptyManager: manager, provider: provider() });

    expect(id).toBeNull();
    expect(store.size).toBe(0);
    expect(store.nextAgentId.current).toBe(1);
  });

  // ── Process exit cleanup ─────────────────────────────────────

  it('removes the agent and announces the close when the process exits', () => {
    const harness = workingPtyManager();
    const id = launch(harness)!;

    harness.spawned[0].exit(3);

    expect(broadcasts).toContainEqual({ type: 'terminalSessionClosed', agentId: id, exitCode: 3 });
    expect(store.has(id)).toBe(false);
    expect(harness.manager.has(id)).toBe(false);
  });

  it("removes the Lead's teammates when its process exits", () => {
    const harness = workingPtyManager();
    const id = launch(harness)!;
    const lead = store.get(id)!;
    store.set(id + 1, { ...lead, id: id + 1, leadAgentId: id, agentName: 'review-helper' });

    harness.spawned[0].exit(0);

    expect(store.has(id)).toBe(false);
    expect(store.has(id + 1)).toBe(false);
  });

  // ── JSONL adoption poll ──────────────────────────────────────

  it('starts watching the session JSONL once it appears', () => {
    vi.useFakeTimers();
    const harness = workingPtyManager();
    const id = launch(harness)!;
    const agent = store.get(id)!;

    // File not there yet: the poll stays armed.
    vi.advanceTimersByTime(JSONL_POLL_INTERVAL_MS);
    expect(runtime.jsonlPollTimers.has(id)).toBe(true);

    fs.writeFileSync(agent.jsonlFile, '');
    vi.advanceTimersByTime(JSONL_POLL_INTERVAL_MS);

    expect(runtime.jsonlPollTimers.has(id)).toBe(false);
    expect(runtime.pollingTimers.has(id)).toBe(true);
  });

  it('does not adopt the JSONL of an agent that was closed while polling', () => {
    vi.useFakeTimers();
    const harness = workingPtyManager();
    const id = launch(harness)!;
    const agent = store.get(id)!;

    runtime.removeAgent(id);
    fs.writeFileSync(agent.jsonlFile, '');
    vi.advanceTimersByTime(JSONL_POLL_INTERVAL_MS);

    expect(runtime.jsonlPollTimers.has(id)).toBe(false);
    expect(runtime.pollingTimers.has(id)).toBe(false);
  });
  // ── Asleep: the process ends, the agent stays ────────────────

  /** Agents persisted in memory, as the state file would hold them. */
  function memoryState(initial: PersistedAgent[] = []): () => PersistedAgent[] {
    let saved = initial;
    store.setAdapter({
      saveAgents: (agents: PersistedAgent[]) => {
        saved = agents;
      },
      loadAgents: () => saved,
    } as unknown as StateAdapter);
    return () => saved;
  }

  function deps(harness: PtyHarness) {
    return { store, runtime, ptyManager: harness.manager, provider: provider() };
  }

  it('puts an agent to sleep: its process ends, its character, session and card stay', () => {
    const saved = memoryState();
    const harness = workingPtyManager();
    const id = launch(harness, { directoryPath: tempDir, palette: 2 })!;
    const sessionId = store.get(id)!.sessionId;

    expect(putAgentToSleep(deps(harness), id)).toBe(true);
    harness.spawned[0].exit(0); // the ended process reports its exit

    expect(store.get(id)).toMatchObject({ asleep: true, sessionId, palette: 2, cwd: tempDir });
    expect(harness.manager.has(id)).toBe(false);
    expect(broadcasts).toContainEqual({ type: 'agentAsleep', id, asleep: true });
    expect(broadcasts.some((m) => m.type === 'agentClosed')).toBe(false);
    expect(saved().find((a) => a.id === id)).toMatchObject({ asleep: true, cwd: tempDir });
    // Asleep already, or never ours: nothing to do.
    expect(putAgentToSleep(deps(harness), id)).toBe(false);
    expect(putAgentToSleep(deps(harness), 99)).toBe(false);
  });

  it('wakes a sleeping agent: its session resumed in a new terminal, starting on the task', () => {
    memoryState();
    const harness = workingPtyManager();
    const id = launch(harness, { directoryPath: tempDir })!;
    const sessionId = store.get(id)!.sessionId;
    fs.writeFileSync(store.get(id)!.jsonlFile, '{"type":"user"}\n');
    putAgentToSleep(deps(harness), id);
    broadcasts.length = 0;

    expect(wakeAgent(deps(harness), id, { prompt: 'Review the login PR' })).toBe(true);

    expect(harness.spawnArgs[1].args).toEqual(['--resume', sessionId, 'Review the login PR']);
    expect(harness.spawnArgs[1].options.cwd).toBe(tempDir);
    expect(store.get(id)?.asleep).toBe(false);
    expect(store.get(id)?.fileOffset).toBe(fs.statSync(store.get(id)!.jsonlFile).size);
    expect(harness.manager.has(id)).toBe(true);
    expect(broadcasts).toContainEqual({ type: 'agentAsleep', id, asleep: false });
    expect(broadcasts).toContainEqual({ type: 'terminalSessionOpened', agentId: id });
    expect(wakeAgent(deps(harness), id)).toBe(false); // awake already

    // Its new process ending closes it as usual.
    harness.spawned[1].exit(0);
    expect(store.has(id)).toBe(false);
  });

  it('starts an agent over: a fresh session under the same agent, its character and skills kept', () => {
    memoryState();
    const harness = workingPtyManager();
    const id = launch(harness, { directoryPath: tempDir, palette: 2 })!;
    const old = { ...store.get(id)! };
    fs.writeFileSync(old.jsonlFile, '{"type":"user"}\n');
    broadcasts.length = 0;

    expect(resetAgentSession(deps(harness), id)).toBe(true);
    harness.spawned[0].exit(0); // the old process reports its end late

    const agent = store.get(id)!;
    expect(agent.sessionId).not.toBe(old.sessionId);
    expect(agent).toMatchObject({ palette: 2, repeat: 0, cwd: tempDir, asleep: false });
    expect(agent.fileOffset).toBe(0);
    expect(agent.jsonlFile).toBe(path.join(projectDir, `${agent.sessionId}.jsonl`));
    // a new session (no --resume), in the same Directory
    expect(harness.spawnArgs[1].args).toEqual(['--session-id', agent.sessionId]);
    expect(harness.spawnArgs[1].options.cwd).toBe(tempDir);
    expect(harness.manager.has(id)).toBe(true);
    expect(runtime.dismissalTracker.isPermanentlyDismissed(old.jsonlFile)).toBe(true);
    expect(broadcasts).toContainEqual({ type: 'agentSessionReset', id });
    expect(broadcasts).toContainEqual({
      type: 'agentContextUsage',
      id,
      contextTokens: 0,
      maxContextTokens: expect.any(Number),
    });
    expect(broadcasts.some((m) => m.type === 'agentClosed')).toBe(false);

    // Asleep, it wakes on a fresh session too; an agent that isn't ours stays as it is.
    putAgentToSleep(deps(harness), id);
    const asleepSession = store.get(id)!.sessionId;
    expect(resetAgentSession(deps(harness), id)).toBe(true);
    expect(store.get(id)?.sessionId).not.toBe(asleepSession);
    expect(store.get(id)?.asleep).toBe(false);
    expect(resetAgentSession(deps(harness), 99)).toBe(false);
  });

  it('a character keeps its stars through sleep, wake and reset: they belong to it, not to the session', () => {
    memoryState();
    const harness = workingPtyManager();
    const id = launch(harness, { directoryPath: tempDir, palette: 2 })!;
    const characterId = getCharacterProfiles()[2]?.id;
    expect(characterId).toBeTruthy();
    rewardCharacter(() => {}, characterId, 1, 'good start');
    rewardCharacter(() => {}, characterId, 1);
    const before = JSON.stringify(getRewards());
    broadcasts.length = 0;

    putAgentToSleep(deps(harness), id);
    wakeAgent(deps(harness), id);
    resetAgentSession(deps(harness), id);

    expect(getRewards()[characterId!].stars).toBe(2);
    expect(JSON.stringify(getRewards())).toBe(before);
    expect(broadcasts.some((m) => m.type === 'rewardsLoaded')).toBe(false);
    // closing the agent leaves them too (a relaunch of the character starts with them)
    store.delete(id);
    expect(getRewards()[characterId!].stars).toBe(2);
  });

  it('a slept terminal ending late does not close the woken agent', () => {
    memoryState();
    const harness = workingPtyManager();
    const id = launch(harness, { directoryPath: tempDir })!;
    putAgentToSleep(deps(harness), id);
    wakeAgent(deps(harness), id);

    harness.spawned[0].exit(0); // the first process's exit arrives after the wake

    expect(store.has(id)).toBe(true);
    expect(harness.manager.has(id)).toBe(true);
  });

  it('brings back the agents that were asleep when the server stopped, asleep', () => {
    const asleep = {
      id: 4,
      sessionId: '0b8a701c-400d-41ea-801f-40de5e070a8d',
      jsonlFile: path.join(projectDir, 'x.jsonl'),
      projectDir,
      cwd: tempDir,
      palette: 1,
      asleep: true,
    } as PersistedAgent;
    const awake = { ...asleep, id: 5, sessionId: 'other', asleep: undefined } as PersistedAgent;
    memoryState([asleep, awake]);
    const harness = workingPtyManager();

    expect(restoreSleepingAgents(deps(harness))).toEqual([4]);

    expect(store.get(4)).toMatchObject({
      asleep: true,
      cwd: tempDir,
      palette: 1,
      isExternal: false,
    });
    expect(store.has(5)).toBe(false); // an awake one died with the server
    expect(store.nextAgentId.current).toBe(5);
    expect(wakeAgent(deps(harness), 4)).toBe(true);
    expect(harness.spawnArgs[0].args).toEqual(['--resume', asleep.sessionId]);
  });

  it('every running agent falls asleep when the server stops with its terminals', () => {
    const saved = memoryState();
    const harness = workingPtyManager();
    const id = launch(harness, { directoryPath: tempDir })!;

    sleepForShutdown(deps(harness));

    expect(saved().find((a) => a.id === id)?.asleep).toBe(true);
  });
});
