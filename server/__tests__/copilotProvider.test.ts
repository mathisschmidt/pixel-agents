import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AgentStateStore } from '../src/agentStateStore.js';
import { HookEventHandler } from '../src/hookEventHandler.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import { copilotProvider } from '../src/providers/hook/copilot/copilot.js';
import { copilotHooksFile } from '../src/providers/hook/copilot/copilotHooks.js';
import { hookProviders, selectHookProvider } from '../src/providers/index.js';
import { SessionRouter } from '../src/sessionRouter.js';
import type { AgentState } from '../src/types.js';

/**
 * GitHub Copilot CLI as a provider: its hook payloads become AgentEvents, its hooks file is one we
 * author alone (the user's are never touched), a launch builds Copilot's command line, and the
 * agent the office launched adopts the session id Copilot chose. The real CLI is never run.
 */

describe('copilot normalizeHookEvent', () => {
  const sessionId = 's-1';
  const normalize = (raw: Record<string, unknown>) =>
    copilotProvider.normalizeHookEvent({ session_id: sessionId, ...raw });

  it('turns a camelCase tool call (arguments as a JSON string) into a toolStart', () => {
    const out = normalize({
      hook_event_name: 'preToolUse',
      toolName: 'bash',
      toolArgs: JSON.stringify({ command: 'ls' }),
    });
    expect(out?.event).toMatchObject({
      kind: 'toolStart',
      toolName: 'bash',
      input: { command: 'ls' },
    });
  });

  it('reads the snake_case payload of a PascalCase event name too', () => {
    const out = normalize({
      hook_event_name: 'PreToolUse',
      tool_name: 'view',
      tool_input: { path: '/a/b.ts' },
    });
    expect(out?.event).toMatchObject({
      kind: 'toolStart',
      toolName: 'view',
      input: { path: '/a/b.ts' },
    });
  });

  it('maps the rest of the lifecycle, and drops what it does not know', () => {
    expect(normalize({ hook_event_name: 'postToolUse' })?.event.kind).toBe('toolEnd');
    expect(normalize({ hook_event_name: 'agentStop' })?.event.kind).toBe('turnEnd');
    expect(normalize({ hook_event_name: 'sessionEnd', reason: 'complete' })?.event).toEqual({
      kind: 'sessionEnd',
      reason: 'complete',
    });
    expect(normalize({ hook_event_name: 'sessionStart', source: 'new', cwd: '/w' })?.event).toEqual(
      {
        kind: 'sessionStart',
        source: 'new',
        cwd: '/w',
      },
    );
    expect(normalize({ hook_event_name: 'userPromptSubmitted' })).toBeNull();
    expect(copilotProvider.normalizeHookEvent({ hook_event_name: 'agentStop' })).toBeNull();
  });

  // Payload shapes captured from Copilot CLI 1.0.125.
  it('names the call that ends, asks permission on its prompt, and drops a sub-agent’s own events', () => {
    expect(normalize({ hook_event_name: 'postToolUse', toolCallId: 'call_1' })?.event).toEqual({
      kind: 'toolEnd',
      toolId: 'call_1',
    });
    expect(
      normalize({ hook_event_name: 'Notification', notification_type: 'permission_prompt' })?.event,
    ).toEqual({ kind: 'permissionRequest' });
    expect(normalize({ hook_event_name: 'agentStop', parentAgentId: 'p' })).toBeNull();
  });

  it('says what a tool does in Copilot’s own tool names', () => {
    expect(copilotProvider.formatToolStatus('bash', { command: 'npm test' })).toBe(
      'Running: npm test',
    );
    expect(copilotProvider.formatToolStatus('view', { path: '/a/b.ts' })).toBe('Reading b.ts');
    expect(copilotProvider.formatToolStatus('mystery')).toBe('Using mystery');
    expect(copilotProvider.readingTools.has('view')).toBe(true);
    expect(copilotProvider.team).toBeUndefined();
  });
});

describe('copilot buildLaunchCommand', () => {
  const build = copilotProvider.buildLaunchCommand!;

  it('names no id for a new session (Copilot names it) and resumes by id', () => {
    expect(build('id-1', '/w').args).toEqual([]);
    expect(build('id-1', '/w', { resume: true }).args).toEqual(['--resume=id-1']);
    expect(build('id-1', '/w').command).toBe('copilot');
  });

  it('carries permissions, the MCP file and the first prompt; the brief becomes the prompt', () => {
    expect(
      build('id-1', '/w', { bypassPermissions: true, mcpConfig: '/m.json', prompt: 'do it' }).args,
    ).toEqual(['--allow-all-tools', '--additional-mcp-config', '@/m.json', '-i', 'do it']);
    expect(
      build('id-1', '/w', {
        brief: { instructions: 'be brief', allowedCommands: ['tasks add'] },
        prompt: 'go',
      }).args,
    ).toEqual(['--allow-tool', 'shell(tasks add)', '-i', 'be brief\n\ngo']);
  });
});

describe('copilot hooks file', () => {
  let home: string;
  let savedHome: string | undefined;
  let savedCopilotHome: string | undefined;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-copilot-'));
    savedHome = process.env.HOME;
    savedCopilotHome = process.env.COPILOT_HOME;
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    process.env.COPILOT_HOME = path.join(home, '.copilot');
  });
  afterEach(() => {
    process.env.HOME = savedHome;
    if (savedCopilotHome === undefined) delete process.env.COPILOT_HOME;
    else process.env.COPILOT_HOME = savedCopilotHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('installs a file of its own, once, and removes it again', async () => {
    expect(await copilotProvider.areHooksInstalled()).toBe(false);
    await copilotProvider.installHooks('http://127.0.0.1:1', 't');
    await copilotProvider.installHooks('http://127.0.0.1:1', 't');
    expect(await copilotProvider.areHooksInstalled()).toBe(true);
    const file = JSON.parse(fs.readFileSync(copilotHooksFile(), 'utf-8'));
    expect(file.version).toBe(1);
    expect(file.hooks.preToolUse).toHaveLength(1);
    expect(file.hooks.preToolUse[0].command).toMatch(/claude-hook\.js" copilot preToolUse$/);

    await copilotProvider.uninstallHooks();
    expect(fs.existsSync(copilotHooksFile())).toBe(false);
    expect(await copilotProvider.areHooksInstalled()).toBe(false);
  });

  it('keeps what the user added to the file, and refuses a file that is not JSON', async () => {
    fs.mkdirSync(path.dirname(copilotHooksFile()), { recursive: true });
    fs.writeFileSync(
      copilotHooksFile(),
      JSON.stringify({
        version: 1,
        hooks: { preToolUse: [{ type: 'command', bash: 'echo mine' }] },
      }),
    );
    await copilotProvider.installHooks('', '');
    await copilotProvider.uninstallHooks();
    const left = JSON.parse(fs.readFileSync(copilotHooksFile(), 'utf-8'));
    expect(left.hooks).toEqual({ preToolUse: [{ type: 'command', bash: 'echo mine' }] });

    fs.writeFileSync(copilotHooksFile(), '{ not json');
    await expect(copilotProvider.installHooks('', '')).rejects.toThrow();
    expect(fs.readFileSync(copilotHooksFile(), 'utf-8')).toBe('{ not json');
  });
});

describe('a CLI that names its own sessions', () => {
  const agent = (over: Partial<AgentState>): AgentState =>
    ({
      id: 1,
      sessionId: 'minted-by-the-office',
      isExternal: false,
      cwd: '/work/app',
      projectDir: '/x',
      jsonlFile: '/x/none.jsonl',
      fileOffset: 0,
      lineBuffer: '',
      activeToolIds: new Set(),
      activeToolStatuses: new Map(),
      activeToolNames: new Map(),
      activeSubagentToolIds: new Map(),
      activeSubagentToolNames: new Map(),
      backgroundSpawns: new Map(),
      hookDelivered: false,
      ...over,
    }) as AgentState;

  const setup = (provider = copilotProvider) => {
    const store = new AgentStateStore();
    const router = new SessionRouter();
    const handler = new HookEventHandler(store, new Map(), new Map(), provider, router);
    return { store, router, handler };
  };

  it('takes the id its first SessionStart reports, then follows that session', () => {
    const { store, router, handler } = setup();
    store.set(1, agent({}));
    handler.handleEvent('copilot', {
      hook_event_name: 'sessionStart',
      session_id: 'chosen-by-copilot',
      cwd: '/work/app',
    });
    expect(store.get(1)!.sessionId).toBe('chosen-by-copilot');
    expect(router.resolve('chosen-by-copilot')).toBe(1);

    handler.handleEvent('copilot', {
      hook_event_name: 'preToolUse',
      session_id: 'chosen-by-copilot',
      toolName: 'bash',
      toolArgs: { command: 'ls' },
    });
    expect(store.get(1)!.currentHookToolName).toBe('bash');
  });

  it('removes a sub-agent character when its task call ends, not at the end of the turn', () => {
    const { store, handler } = setup();
    const sent: unknown[] = [];
    store.on('broadcast', (m: unknown) => sent.push(m));
    store.set(1, agent({ sessionId: 's' }));
    const call = { session_id: 's', toolCallId: 'call_1', toolName: 'task' };
    handler.handleEvent('copilot', { hook_event_name: 'preToolUse', ...call });
    handler.handleEvent('copilot', { hook_event_name: 'postToolUse', ...call });
    expect(sent).toContainEqual({
      type: 'agentToolStart',
      id: 1,
      toolId: 'call_1',
      status: 'Running subtask',
      toolName: 'task',
    });
    expect(sent).toContainEqual({ type: 'subagentClear', id: 1, parentToolId: 'call_1' });
  });

  it('leaves an agent in another directory, an asleep one and a Claude office alone', () => {
    const { store, handler } = setup();
    store.set(1, agent({ cwd: '/elsewhere' }));
    store.set(2, agent({ id: 2, sessionId: 'asleep', asleep: true }));
    handler.handleEvent('copilot', {
      hook_event_name: 'sessionStart',
      session_id: 'chosen',
      cwd: '/work/app',
    });
    expect(store.get(1)!.sessionId).toBe('minted-by-the-office');
    expect(store.get(2)!.sessionId).toBe('asleep');

    const claude = setup(claudeProvider);
    claude.store.set(1, agent({}));
    claude.handler.handleEvent('claude', {
      hook_event_name: 'SessionStart',
      session_id: 'other',
      cwd: '/work/app',
    });
    expect(claude.store.get(1)!.sessionId).toBe('minted-by-the-office');
  });
});

describe('--provider', () => {
  afterEach(() => {
    selectHookProvider('claude');
  });

  it('narrows the registry to the one provider, and refuses an unknown id', () => {
    expect(selectHookProvider('nope')).toBeUndefined();
    expect(hookProviders.map((p) => p.id)).toEqual(['claude']);
    expect(selectHookProvider('copilot')?.id).toBe('copilot');
    expect(hookProviders.map((p) => p.id)).toEqual(['copilot']);
  });
});
