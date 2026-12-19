import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CharacterProfile } from '../../core/src/characterProfiles.js';
import { parseCharacterProfiles } from '../../core/src/characterProfiles.js';
import type { Task } from '../../core/src/messages.js';
import {
  cleanNickname,
  parseTasks,
  rolesTake,
  shortName,
  taskNeeds,
  taskPrompt,
} from '../../core/src/tasks.js';
import { createAgentState } from '../src/agentState.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { LINEAR_API_KEY_ENV, LINEAR_TEAM_ENV, TASKS_FILE_NAME } from '../src/constants.js';
import { dataPath } from '../src/dataDir.js';
import type {
  LinearIssue,
  LinearLabel,
  LinearRequest,
  LinearState,
} from '../src/taskBoard/linear/linearApi.js';
import { LinearTaskBoard } from '../src/taskBoard/linear/linearBoard.js';
import { linearConfig } from '../src/taskBoard/linear/linearConfig.js';
import {
  issueToTask,
  pickStates,
  pickTeam,
  updateFor,
} from '../src/taskBoard/linear/linearTasks.js';
import {
  agentTicket,
  changeTasks,
  commentOnAgentTask,
  createTask,
  getTasks,
  setRemoteTaskBoard,
  tasksLoadedMessage,
} from '../src/taskBoard/taskBoard.js';
import { inheritedEnv } from '../src/terminal/terminalEnv.js';

// ── A tiny Linear: one team, its states and labels, its tickets ──

interface FakeLinear {
  request: LinearRequest;
  states: LinearState[];
  labels: LinearLabel[];
  issues: LinearIssue[];
  comments: {
    issueId: string;
    node: { body: string; createdAt: string; user: { name: string } | null };
  }[];
  calls: { op: string; variables: Record<string, unknown> }[];
  /** Hold the next board read until released (a poll crossing a write). */
  holdNextRead(): () => void;
  issue(ref: string): LinearIssue;
}

const TEAM = { id: 'team-1', key: 'PIX', name: 'Pixel' };

function fakeLinear(opts: { withBlocked?: boolean; withAgentGroup?: boolean } = {}): FakeLinear {
  let n = 0;
  const id = (prefix: string) => `${prefix}-${++n}`;
  const states: LinearState[] = [
    { id: 'st-backlog', name: 'Backlog', type: 'backlog', position: 0 },
    { id: 'st-todo', name: 'Todo', type: 'unstarted', position: 1 },
    { id: 'st-doing', name: 'In Progress', type: 'started', position: 2 },
    { id: 'st-done', name: 'Done', type: 'completed', position: 3 },
    { id: 'st-canceled', name: 'Canceled', type: 'canceled', position: 4 },
  ];
  if (opts.withBlocked) {
    states.push({ id: 'st-blocked', name: 'Blocked', type: 'started', position: 5 });
  }
  const labels: LinearLabel[] = [
    { id: 'lb-dev', name: 'dev', isGroup: false, parent: null, team: null },
    { id: 'lb-pixel', name: 'pixel', isGroup: false, parent: null, team: { id: TEAM.id } },
  ];
  if (opts.withAgentGroup) {
    labels.push({
      id: 'lb-agent',
      name: 'Agent',
      isGroup: true,
      parent: null,
      team: { id: TEAM.id },
    });
  }
  const issues: LinearIssue[] = [];
  const comments: FakeLinear['comments'] = [];
  const calls: FakeLinear['calls'] = [];
  let held: Promise<void> | null = null;
  const stateOf = (stateId: string) => {
    const s = states.find((x) => x.id === stateId)!;
    return { id: s.id, name: s.name, type: s.type };
  };
  const labelNode = (labelId: string) => {
    const l = labels.find((x) => x.id === labelId)!;
    return { id: l.id, name: l.name, parent: l.parent };
  };
  const snapshot = (issue: LinearIssue): LinearIssue => JSON.parse(JSON.stringify(issue));

  const request = (async (query: string, variables: Record<string, unknown> = {}) => {
    const op = /query (\w+)|mutation (\w+)/.exec(query)!.slice(1).find(Boolean)!;
    calls.push({ op, variables });
    switch (op) {
      case 'PixelAgentsTeams':
        return { teams: { nodes: [TEAM, { id: 'team-2', key: 'OPS', name: 'Ops' }] } };
      case 'PixelAgentsTeamSetup':
        return {
          team: { states: { nodes: states.map((s) => ({ ...s })) } },
          issueLabels: { nodes: labels.map((l) => ({ ...l })) },
          organization: { urlKey: 'acme' },
        };
      case 'PixelAgentsStateCreate': {
        const input = variables.input as Record<string, string>;
        const state = { id: 'st-blocked', name: input.name, type: input.type, position: 9 };
        states.push(state);
        return { workflowStateCreate: { success: true, workflowState: state } };
      }
      case 'PixelAgentsLabelCreate': {
        const input = variables.input as Record<string, unknown>;
        const label: LinearLabel = {
          id: input.isGroup ? 'lb-agent' : id('lb'),
          name: String(input.name),
          isGroup: input.isGroup === true,
          parent: input.parentId ? { id: String(input.parentId) } : null,
          team: input.teamId ? { id: String(input.teamId) } : null,
        };
        labels.push(label);
        return { issueLabelCreate: { success: true, issueLabel: label } };
      }
      case 'PixelAgentsBoard': {
        const read = issues.map(snapshot);
        if (held) await held;
        return { issues: { nodes: read } };
      }
      case 'PixelAgentsIssueCreate': {
        const input = variables.input as Record<string, unknown>;
        const issue: LinearIssue = {
          id: id('uuid'),
          identifier: `PIX-${issues.length + 1}`,
          title: String(input.title),
          description: String(input.description ?? ''),
          url: `https://linear.app/acme/issue/PIX-${issues.length + 1}`,
          createdAt: new Date(1000 + issues.length).toISOString(),
          updatedAt: new Date(1000 + issues.length).toISOString(),
          state: stateOf(String(input.stateId)),
          labels: { nodes: ((input.labelIds as string[]) ?? []).map(labelNode) },
        };
        issues.push(issue);
        return { issueCreate: { success: true, issue: snapshot(issue) } };
      }
      case 'PixelAgentsIssueUpdate': {
        const issue = issues.find((i) => i.id === variables.id)!;
        const input = variables.input as Record<string, unknown>;
        if (input.stateId) issue.state = stateOf(String(input.stateId));
        if (typeof input.title === 'string') issue.title = input.title;
        if (typeof input.description === 'string') issue.description = input.description;
        const removed = (input.removedLabelIds as string[]) ?? [];
        issue.labels.nodes = issue.labels.nodes.filter((l) => !removed.includes(l.id));
        for (const added of (input.addedLabelIds as string[]) ?? []) {
          issue.labels.nodes.push(labelNode(added));
        }
        return { issueUpdate: { success: true, issue: snapshot(issue) } };
      }
      case 'PixelAgentsTicket': {
        const issue = issues.find((i) => i.id === variables.id);
        if (!issue) return { issue: null };
        return {
          issue: {
            ...snapshot(issue),
            comments: { nodes: comments.filter((c) => c.issueId === issue.id).map((c) => c.node) },
          },
        };
      }
      case 'PixelAgentsComment': {
        const input = variables.input as { issueId: string; body: string };
        const node = {
          body: input.body,
          createdAt: new Date(5000 + comments.length).toISOString(),
          user: { name: 'Mathis' },
        };
        comments.push({ issueId: input.issueId, node });
        return {
          commentCreate: {
            success: true,
            comment: { id: id('cm'), url: `https://linear.app/acme/comment/${comments.length}` },
          },
        };
      }
      case 'PixelAgentsIssueArchive': {
        const at = issues.findIndex((i) => i.id === variables.id);
        issues.splice(at, 1);
        return { issueArchive: { success: true } };
      }
      default:
        throw new Error(`unexpected ${op}`);
    }
  }) as LinearRequest;

  return {
    request,
    states,
    labels,
    issues,
    comments,
    calls,
    holdNextRead() {
      let release!: () => void;
      held = new Promise<void>((resolve) => (release = resolve));
      return () => {
        held = null;
        release();
      };
    },
    issue: (ref) => issues.find((i) => i.identifier === ref)!,
  };
}

/** A ticket straight into the fake Linear (made by a person in Linear's app). */
function ticket(
  linear: FakeLinear,
  title: string,
  opts: { state?: string; labels?: string[] } = {},
): LinearIssue {
  const n = linear.issues.length + 1;
  const issue: LinearIssue = {
    id: `uuid-t${n}`,
    identifier: `PIX-${n}`,
    title,
    description: `About ${title}`,
    url: `https://linear.app/acme/issue/PIX-${n}`,
    createdAt: new Date(1000 + n).toISOString(),
    updatedAt: new Date(1000 + n).toISOString(),
    state: (() => {
      const s = linear.states.find((x) => x.id === (opts.state ?? 'st-todo'))!;
      return { id: s.id, name: s.name, type: s.type };
    })(),
    labels: {
      nodes: (opts.labels ?? []).map((labelId) => {
        const l = linear.labels.find((x) => x.id === labelId)!;
        return { id: l.id, name: l.name, parent: l.parent };
      }),
    },
  };
  linear.issues.push(issue);
  return issue;
}

const PROFILES: CharacterProfile[] = parseCharacterProfiles([
  {
    id: 'c-bob',
    body: 'flat',
    name: 'Robert the Builder',
    nickname: 'Bob',
    roles: ['dev', 'pixel'],
  },
  { id: 'c-ann', body: 'flat', name: 'Ann', roles: ['dev'] },
])!;

function agentWearing(store: AgentStateStore, id: number, palette: number): void {
  const agent = createAgentState({
    id,
    sessionId: `s-${id}`,
    projectDir: '/p',
    jsonlFile: `/p/s-${id}.jsonl`,
    isExternal: false,
  });
  agent.palette = palette;
  store.set(id, agent);
}

describe('Linear: matching and nicknames (core)', () => {
  it('a character takes a ticket only when its roles hold every label', () => {
    expect(rolesTake(['dev', 'pixel'], ['Dev', 'Pixel'])).toBe(true);
    expect(rolesTake(['dev'], ['dev', 'pixel'])).toBe(false);
    expect(rolesTake(['dev'], ['dev'])).toBe(true);
    expect(rolesTake(['dev'], [])).toBe(true); // no label: any character with a role
    expect(rolesTake([], [])).toBe(false); // no role: never
  });

  it('a task needs its labels, else its role', () => {
    expect(taskNeeds({ labels: ['Dev', 'dev ', 'Pixel'] })).toEqual(['dev', 'pixel']);
    expect(taskNeeds({ role: 'Reviewer' })).toEqual(['reviewer']);
    expect(taskNeeds({})).toEqual([]);
  });

  it('keeps a nickname short and clean, and falls back to the name', () => {
    expect(cleanNickname('  Bob   the  cat ')).toBe('Bob the cat');
    expect(cleanNickname('x'.repeat(40))).toHaveLength(24);
    expect(shortName({ name: 'Robert', nickname: 'Bob' }, '?')).toBe('Bob');
    expect(shortName({ name: 'Robert' }, '?')).toBe('Robert');
    expect(shortName(undefined, 'Agent 3')).toBe('Agent 3');
    const [profile] = parseCharacterProfiles([{ body: 'flat', nickname: '   ' }])!;
    expect(profile.nickname).toBeUndefined();
  });

  it('keeps a ticket’s labels, identifier and https link through the wire', () => {
    const [task] = parseTasks([
      {
        id: 'PIX-1',
        title: 'T',
        details: '',
        state: 'todo',
        createdAt: 1,
        updatedAt: 1,
        labels: ['dev'],
        ref: 'PIX-1',
        url: 'https://linear.app/acme/issue/PIX-1',
      },
      {
        id: 'PIX-2',
        title: 'T',
        details: '',
        state: 'todo',
        createdAt: 1,
        updatedAt: 1,
        url: 'javascript:alert(1)',
      },
    ])!;
    expect(task).toMatchObject({
      labels: ['dev'],
      ref: 'PIX-1',
      url: expect.stringMatching(/^https:/),
    });
    expect(
      parseTasks([
        {
          id: 'PIX-2',
          title: 'T',
          details: '',
          state: 'todo',
          createdAt: 1,
          updatedAt: 1,
          url: 'javascript:alert(1)',
        },
      ])![0].url,
    ).toBeUndefined();
    expect(taskPrompt(task)).toContain('Linear ticket PIX-1: T');
  });
});

describe('Linear: the rules (pure)', () => {
  it('picks the team by key or name, or the only one', () => {
    expect(pickTeam([TEAM], undefined)).toBe(TEAM);
    expect(pickTeam([TEAM, { id: 'x', key: 'OPS', name: 'Ops' }], 'pixel')).toBe(TEAM);
    expect(pickTeam([TEAM, { id: 'x', key: 'OPS', name: 'Ops' }], undefined)).toMatch(/several/);
    expect(pickTeam([TEAM], 'NOPE')).toMatch(/no team/);
  });

  it('finds the four columns, Blocked missing until created', () => {
    const linear = fakeLinear();
    expect(pickStates(linear.states, 'Blocked')).toEqual({
      todo: 'st-todo',
      doing: 'st-doing',
      waiting: null,
      done: 'st-done',
    });
  });

  it('works unclaimed Todo tickets and its own, never a person’s or a claimed one in Todo', () => {
    const linear = fakeLinear({ withBlocked: true, withAgentGroup: true });
    linear.labels.push({
      id: 'lb-bob',
      name: 'Bob',
      isGroup: false,
      parent: { id: 'lb-agent' },
      team: null,
    });
    const ctx = {
      agentGroupId: 'lb-agent',
      states: { todo: 'st-todo', doing: 'st-doing', waiting: 'st-blocked', done: 'st-done' },
      claimed: () => false,
      agentFor: (_ref: string, nickname?: string) => (nickname === 'Bob' ? 7 : undefined),
    };
    const free = ticket(linear, 'Free', { labels: ['lb-dev', 'lb-pixel'] });
    const mine = ticket(linear, 'Mine', { state: 'st-blocked', labels: ['lb-dev', 'lb-bob'] });
    const persons = ticket(linear, 'A person’s', { state: 'st-doing' });
    const claimedTodo = ticket(linear, 'Claimed, back in Todo', { labels: ['lb-bob'] });
    const backlog = ticket(linear, 'Later', { state: 'st-backlog' });
    expect(issueToTask(free, ctx)).toMatchObject({
      id: 'PIX-1',
      ref: 'PIX-1',
      state: 'todo',
      labels: ['dev', 'pixel'],
      url: 'https://linear.app/acme/issue/PIX-1',
    });
    expect(issueToTask(mine, ctx)).toMatchObject({ state: 'waiting', agentId: 7, labels: ['dev'] });
    expect(issueToTask(persons, ctx)).toBeNull();
    expect(issueToTask(claimedTodo, ctx)).toBeNull();
    expect(issueToTask(backlog, ctx)).toBeNull();
  });

  it('an update claims with the nickname label, and a release takes it off', () => {
    const linear = fakeLinear({ withBlocked: true, withAgentGroup: true });
    const issue = ticket(linear, 'Free', { labels: ['lb-dev'] });
    const states = { todo: 'st-todo', doing: 'st-doing', waiting: 'st-blocked', done: 'st-done' };
    const task: Task = {
      id: 'PIX-1',
      title: 'Free',
      details: 'About Free',
      state: 'doing',
      agentId: 3,
      createdAt: 0,
      updatedAt: 0,
    };
    expect(updateFor(issue, task, states, 'lb-agent', 'lb-bob')).toEqual({
      stateId: 'st-doing',
      addedLabelIds: ['lb-bob'],
    });
    issue.labels.nodes.push({ id: 'lb-bob', name: 'Bob', parent: { id: 'lb-agent' } });
    issue.state = { id: 'st-doing', name: 'In Progress', type: 'started' };
    expect(updateFor(issue, task, states, 'lb-agent', 'lb-bob')).toBeNull();
    const released = { ...task, state: 'todo' as const, agentId: undefined };
    expect(updateFor(issue, released, states, 'lb-agent', undefined)).toEqual({
      stateId: 'st-todo',
      removedLabelIds: ['lb-bob'],
    });
  });
});

describe('Linear: the board', () => {
  let store: AgentStateStore;
  let broadcasts: Record<string, unknown>[];
  let now: number;

  beforeEach(() => {
    store = new AgentStateStore();
    broadcasts = [];
    now = 100_000;
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function board(linear: FakeLinear, team = 'PIX') {
    const b = new LinearTaskBoard({
      request: linear.request,
      team,
      store,
      broadcast: (m) => broadcasts.push(m),
      profiles: () => PROFILES,
      now: () => now,
      pollIntervalMs: 60_000_000, // polled by hand
      orphanGraceMs: 60_000,
    });
    setRemoteTaskBoard(b);
    return b;
  }

  it('sets the team up once: the Blocked state and the Agent label group created', async () => {
    const linear = fakeLinear();
    const b = board(linear);
    await b.refresh();
    expect(linear.states.some((s) => s.name === 'Blocked' && s.type === 'started')).toBe(true);
    expect(linear.labels.some((l) => l.isGroup && l.name === 'Agent')).toBe(true);
    expect(b.describe()).toEqual({ team: 'PIX', url: 'https://linear.app/acme/team/PIX/all' });
    // The first read is announced even with nothing on it: the offices learn it is Linear's.
    expect(tasksLoadedMessage()).toMatchObject({ tasks: [], linear: { team: 'PIX' } });
    await b.refresh();
    expect(linear.calls.filter((c) => c.op === 'PixelAgentsTeamSetup')).toHaveLength(1);
    b.dispose();
  });

  it('mirrors the tickets, sends a claim as the nickname label + In Progress, and Done', async () => {
    const linear = fakeLinear({ withBlocked: true, withAgentGroup: true });
    ticket(linear, 'Fix the sprite', { labels: ['lb-dev', 'lb-pixel'] });
    const b = board(linear);
    await b.refresh();
    expect(getTasks()).toMatchObject([{ id: 'PIX-1', state: 'todo', labels: ['dev', 'pixel'] }]);

    agentWearing(store, 5, 0); // Bob
    changeTasks(
      (m) => broadcasts.push(m),
      (tasks) => tasks.map((t) => ({ ...t, state: 'doing', agentId: 5 })),
    );
    await b.flush();
    const issue = linear.issue('PIX-1');
    expect(issue.state.name).toBe('In Progress');
    expect(issue.labels.nodes.map((l) => l.name).sort()).toEqual(['Bob', 'dev', 'pixel']);
    expect(linear.labels.find((l) => l.name === 'Bob')?.parent?.id).toBe('lb-agent');

    // Its turn ends: Done, still labelled Bob.
    changeTasks(
      (m) => broadcasts.push(m),
      (tasks) => tasks.map((t) => ({ ...t, state: 'done' })),
    );
    await b.flush();
    expect(linear.issue('PIX-1').state.name).toBe('Done');
    now += 1;
    await b.refresh();
    expect(getTasks()).toMatchObject([{ id: 'PIX-1', state: 'done', agentId: 5 }]);
    b.dispose();
  });

  it('a poll that crossed a claim never undoes it', async () => {
    const linear = fakeLinear({ withBlocked: true, withAgentGroup: true });
    ticket(linear, 'Fix the sprite', { labels: ['lb-dev'] });
    const b = board(linear);
    await b.refresh();
    agentWearing(store, 5, 1); // Ann, no nickname: her name is the label

    const release = linear.holdNextRead();
    now += 10;
    const crossing = b.refresh(); // reads the ticket unclaimed, answers late
    await Promise.resolve();
    changeTasks(
      (m) => broadcasts.push(m),
      (tasks) => tasks.map((t) => ({ ...t, state: 'doing', agentId: 5 })),
    );
    await b.flush();
    release();
    await crossing;
    expect(getTasks()).toMatchObject([{ state: 'doing', agentId: 5 }]);
    expect(linear.issue('PIX-1').labels.nodes.map((l) => l.name)).toContain('Ann');
    b.dispose();
  });

  it('an agent that leaves puts its ticket back in Todo without its label', async () => {
    const linear = fakeLinear({ withBlocked: true, withAgentGroup: true });
    ticket(linear, 'Fix it', { labels: ['lb-dev'] });
    const b = board(linear);
    await b.refresh();
    agentWearing(store, 5, 1);
    changeTasks(
      (m) => broadcasts.push(m),
      (tasks) => tasks.map((t) => ({ ...t, state: 'doing', agentId: 5 })),
    );
    await b.flush();
    changeTasks(
      (m) => broadcasts.push(m),
      (tasks) => tasks.map(({ agentId: _gone, ...t }) => ({ ...t, state: 'todo' })),
    );
    await b.flush();
    const issue = linear.issue('PIX-1');
    expect(issue.state.name).toBe('Todo');
    expect(issue.labels.nodes.map((l) => l.name)).toEqual(['dev']);
    b.dispose();
  });

  it('after a restart, finds who works a ticket by its nickname, and frees one nobody wears', async () => {
    const linear = fakeLinear({ withBlocked: true, withAgentGroup: true });
    linear.labels.push(
      { id: 'lb-bob', name: 'Bob', isGroup: false, parent: { id: 'lb-agent' }, team: null },
      { id: 'lb-zed', name: 'Zed', isGroup: false, parent: { id: 'lb-agent' }, team: null },
    );
    ticket(linear, 'Bob’s', { state: 'st-doing', labels: ['lb-dev', 'lb-bob'] });
    ticket(linear, 'Zed’s', { state: 'st-doing', labels: ['lb-dev', 'lb-zed'] });
    agentWearing(store, 9, 0); // Bob, restored
    const b = board(linear);
    await b.refresh();
    expect(getTasks()).toMatchObject([
      { id: 'PIX-1', state: 'doing', agentId: 9 },
      { id: 'PIX-2', state: 'doing' },
    ]);
    expect(linear.issue('PIX-2').state.name).toBe('In Progress'); // within the grace: kept

    now += 60_001;
    await b.refresh();
    await b.flush();
    expect(linear.issue('PIX-2').state.name).toBe('Todo');
    expect(linear.issue('PIX-2').labels.nodes.map((l) => l.name)).toEqual(['dev']);
    expect(linear.issue('PIX-1').state.name).toBe('In Progress');
    b.dispose();
  });

  it('creates a ticket from an office in Todo, its role as a label, and archives one', async () => {
    const linear = fakeLinear({ withBlocked: true, withAgentGroup: true });
    const b = board(linear);
    await b.refresh();
    const created = await createTask((m) => broadcasts.push(m), {
      title: 'Write the docs',
      details: 'All of them',
      role: 'Writer',
    });
    expect(created).toMatchObject({ id: 'PIX-1', state: 'todo', labels: ['Writer'] });
    expect(linear.issue('PIX-1').state.name).toBe('Todo');
    expect(linear.labels.some((l) => l.name === 'Writer' && l.team?.id === TEAM.id)).toBe(true);
    // An existing label is reused, whatever its case.
    await createTask((m) => broadcasts.push(m), { title: 'Another', role: 'DEV' });
    expect(linear.issue('PIX-2').labels.nodes.map((l) => l.id)).toEqual(['lb-dev']);

    await b.refresh();
    expect(await b.remove('PIX-1')).toBe(true);
    expect(linear.issues.map((i) => i.identifier)).toEqual(['PIX-2']);
    b.dispose();
  });

  it('lets an agent read its ticket with its comments and comment on it, under its nickname', async () => {
    const linear = fakeLinear({ withBlocked: true, withAgentGroup: true });
    const t = ticket(linear, 'Fix the sprite', { labels: ['lb-dev'] });
    linear.comments.push({
      issueId: t.id,
      node: { body: 'Use the blue one', createdAt: new Date(4000).toISOString(), user: null },
    });
    const b = board(linear);
    await b.refresh();
    agentWearing(store, 5, 0); // Bob
    changeTasks(
      (m) => broadcasts.push(m),
      (tasks) => tasks.map((task) => ({ ...task, state: 'doing', agentId: 5 })),
    );
    await b.flush();
    // Someone edits the description in Linear meanwhile: the agent reads it fresh.
    linear.issue('PIX-1').description = 'Make it blue';

    const view = await agentTicket(5);
    expect(view?.task).toMatchObject({
      ref: 'PIX-1',
      state: 'doing',
      agentId: 5,
      details: 'Make it blue',
    });
    expect(view?.comments).toEqual([
      { author: 'Linear', body: 'Use the blue one', createdAt: 4000 },
    ]);

    const result = await commentOnAgentTask(5, '  Done: the sprite is blue.  ');
    expect(result).toMatchObject({ ok: true, url: 'https://linear.app/acme/comment/2' });
    expect(linear.comments[1]).toMatchObject({
      issueId: t.id,
      node: { body: '**Bob** (Pixel Agents)\n\nDone: the sprite is blue.' },
    });
    // Another agent with no ticket reaches nothing.
    agentWearing(store, 6, 1);
    expect(await agentTicket(6)).toBeNull();
    expect(await commentOnAgentTask(6, 'Hi')).toMatchObject({ ok: false, status: 404 });
    b.dispose();
  });

  it('a wrong team stops nothing: it logs, and tries again later', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const linear = fakeLinear();
    const b = board(linear, 'NOPE');
    await b.refresh();
    expect(b.describe()).toBeNull();
    expect(error.mock.calls[0][0]).toMatch(/no team "NOPE"/);
    b.dispose();
  });

  it('never writes tasks.json while the board is Linear’s', async () => {
    const linear = fakeLinear({ withBlocked: true, withAgentGroup: true });
    ticket(linear, 'Fix it');
    const b = board(linear);
    await b.refresh();
    changeTasks(
      () => {},
      (tasks) => tasks.map((t) => ({ ...t, title: 'Fixed title' })),
    );
    await b.flush();
    expect(fs.existsSync(dataPath(TASKS_FILE_NAME))).toBe(false);
    expect(linear.issue('PIX-1').title).toBe('Fixed title');
    b.dispose();
  });
});

describe('Linear: settings', () => {
  it('reads the key and team from the environment first, then linear.json', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-linear-'));
    const file = path.join(dir, 'linear.json');
    expect(linearConfig({}, file)).toBeUndefined();
    fs.writeFileSync(file, JSON.stringify({ apiKey: 'lin_file', team: 'OPS' }), { mode: 0o600 });
    expect(linearConfig({}, file)).toEqual({ apiKey: 'lin_file', team: 'OPS' });
    expect(
      linearConfig({ [LINEAR_API_KEY_ENV]: ' lin_env ', [LINEAR_TEAM_ENV]: 'PIX' }, file),
    ).toEqual({
      apiKey: 'lin_env',
      team: 'PIX',
    });
  });

  it('keeps the key from the agents’ terminals', () => {
    process.env[LINEAR_API_KEY_ENV] = 'lin_secret';
    try {
      expect(inheritedEnv({})[LINEAR_API_KEY_ENV]).toBeUndefined();
    } finally {
      delete process.env[LINEAR_API_KEY_ENV];
    }
  });
});
