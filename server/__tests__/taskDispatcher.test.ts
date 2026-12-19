import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { normalizeRole } from '../../core/src/tasks.js';
import { createAgentState } from '../src/agentState.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { addTask, changeTasks, getTasks } from '../src/taskBoard/taskBoard.js';
import { pastedText, type TaskDelivery, TaskDispatcher } from '../src/taskBoard/taskDispatcher.js';

const PICKUP = 1000;
const BOOT = 3000;

function agent(store: AgentStateStore, id: number): void {
  store.set(
    id,
    createAgentState({
      id,
      sessionId: `s-${id}`,
      projectDir: '/p',
      jsonlFile: `/p/s-${id}.jsonl`,
      isExternal: false,
    }),
  );
}

function setup(
  roles: Record<number, string | string[]>,
  opts: {
    launch?: boolean;
    /** The characters (palettes) of each role. */
    characters?: Record<string, number[]>;
    /** The character each agent wears. */
    palettes?: Record<number, number>;
  } = {},
) {
  const store = new AgentStateStore();
  const delivered: { id: number; prompt: string }[] = [];
  const launched: { palette: number; prompt: string }[] = [];
  const woken: { id: number; prompt: string }[] = [];
  const characters = opts.characters ?? { reviewer: [7] };
  const palettes: Record<number, number> = { ...opts.palettes };
  let nextId = 50;
  const delivery: TaskDelivery = {
    canDeliver: (id) => store.has(id) && !store.get(id)!.asleep,
    isAsleep: (id) => store.get(id)?.asleep === true,
    wake: (id, prompt) => {
      woken.push({ id, prompt });
      store.get(id)!.asleep = false;
      store.broadcast({ type: 'agentAsleep', id, asleep: false });
      return true;
    },
    deliver: (id, prompt) => delivered.push({ id, prompt }),
    launch: opts.launch
      ? (palette, prompt) => {
          launched.push({ palette, prompt });
          const id = nextId++;
          roles[id] = Object.keys(characters).filter((r) => characters[r].includes(palette));
          palettes[id] = palette;
          agent(store, id);
          return id;
        }
      : undefined,
  };
  const dispatcher = new TaskDispatcher(store, delivery, {
    rolesOf: (id) => [roles[id] ?? []].flat().filter(Boolean),
    characterOf: (id) => palettes[id],
    // Every need's characters (a ticket's labels: all of them); none = any role's.
    charactersFor: (needs) => {
      const lists = needs.map((n) => characters[normalizeRole(n)] ?? []);
      const all = [...new Set(Object.values(characters).flat())];
      return lists.length === 0 ? all : all.filter((p) => lists.every((l) => l.includes(p)));
    },
    pickupDelayMs: PICKUP,
    bootDelayMs: BOOT,
  });
  const status = (id: number, status: 'active' | 'waiting', awaitingInput?: boolean) =>
    store.broadcast({ type: 'agentStatus', id, status, awaitingInput });
  const add = (title: string, role?: string) =>
    addTask((m) => store.broadcast(m), { title, role })!;
  /** A task as a Linear ticket puts it on the board: needing every one of `labels`. */
  const addTicket = (title: string, labels: string[]) => {
    const task = addTask((m) => store.broadcast(m), { title })!;
    changeTasks(
      (m) => store.broadcast(m),
      (tasks) => tasks.map((t) => (t.id === task.id ? { ...t, labels } : t)),
    );
    return task;
  };
  return { store, dispatcher, delivered, launched, woken, status, add, addTicket };
}

const stateOf = (id: string) => getTasks().find((t) => t.id === id);

describe('TaskDispatcher', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    changeTasks(
      () => {},
      () => [],
    );
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('hands a task to a done agent of its role, and follows it to Done', async () => {
    const { store, dispatcher, delivered, status, add } = setup({ 1: 'frontend' });
    agent(store, 1);
    status(1, 'waiting'); // its turn ended
    const task = add('Fix the header', 'Frontend');

    await vi.advanceTimersByTimeAsync(PICKUP - 1);
    expect(delivered).toEqual([]); // it rests first
    await vi.advanceTimersByTimeAsync(1);
    expect(delivered).toHaveLength(1);
    expect(delivered[0].id).toBe(1);
    expect(delivered[0].prompt).toContain('Fix the header');
    expect(stateOf(task.id)).toMatchObject({ state: 'doing', agentId: 1 });

    // A turn end from before the agent read its task settles nothing.
    status(1, 'waiting');
    expect(stateOf(task.id)?.state).toBe('doing');

    status(1, 'active');
    status(1, 'waiting', true); // it asks the user something
    expect(stateOf(task.id)?.state).toBe('waiting');
    status(1, 'active'); // the user answered
    expect(stateOf(task.id)?.state).toBe('doing');
    status(1, 'waiting');
    expect(stateOf(task.id)?.state).toBe('done');
    dispatcher.dispose();
  });

  it('never hands a task to an agent without the role, or one asking the user something', async () => {
    const { store, dispatcher, delivered, status, add } = setup({ 1: 'reviewer', 2: '' });
    agent(store, 1);
    agent(store, 2);
    add('Fix the header', 'frontend');
    status(1, 'waiting');
    status(2, 'waiting');
    await vi.advanceTimersByTimeAsync(BOOT + PICKUP);
    expect(delivered).toEqual([]);

    add('Anything', undefined); // any role: the reviewer may, the agent with no role may not
    status(1, 'waiting', true); // but the reviewer is waiting on the user
    await vi.advanceTimersByTimeAsync(BOOT + PICKUP);
    expect(delivered).toEqual([]);
    status(1, 'active');
    status(1, 'waiting');
    await vi.advanceTimersByTimeAsync(PICKUP);
    expect(delivered.map((d) => d.id)).toEqual([1]);
    dispatcher.dispose();
  });

  it('gives a freshly launched agent time to start, then hands it a waiting task', async () => {
    const { store, dispatcher, delivered, add } = setup({ 3: 'ops' });
    add('Deploy', 'ops');
    agent(store, 3);
    await vi.advanceTimersByTimeAsync(BOOT - 1);
    expect(delivered).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(delivered.map((d) => d.id)).toEqual([3]);
    dispatcher.dispose();
  });

  it('hands the task back to To do when its agent leaves, without launching a replacement', async () => {
    const { store, dispatcher, launched, status, add } = setup({ 1: 'reviewer' }, { launch: true });
    agent(store, 1);
    status(1, 'waiting');
    const task = add('Review the PR', 'reviewer');
    await vi.advanceTimersByTimeAsync(PICKUP);
    expect(stateOf(task.id)?.agentId).toBe(1);

    store.delete(1);
    await vi.advanceTimersByTimeAsync(PICKUP);
    expect(stateOf(task.id)).toMatchObject({ state: 'todo' });
    expect(stateOf(task.id)?.agentId).toBeUndefined();
    expect(launched).toEqual([]);
    dispatcher.dispose();
  });

  it('wakes an agent for a role nobody in the office has, its session starting on the task', async () => {
    const { dispatcher, launched, add } = setup({}, { launch: true });
    const first = add('Review the PR', 'reviewer');
    const second = add('Review the docs', 'reviewer');
    add('Paint the wall', 'painter'); // no character has it: nothing to launch
    await vi.advanceTimersByTimeAsync(0);
    expect(launched).toHaveLength(1); // one character of the role: one agent
    expect(launched[0].palette).toBe(7);
    expect(launched[0].prompt).toContain('Review the PR');
    expect(stateOf(first.id)).toMatchObject({ state: 'doing', agentId: 50 });
    expect(stateOf(second.id)?.state).toBe('todo'); // waits for that agent
    dispatcher.dispose();
  });

  it('wakes a sleeping agent of the role before launching a new one, on the task', async () => {
    const { store, delivered, launched, woken, status, add } = setup(
      { 1: 'reviewer' },
      { launch: true, palettes: { 1: 7 } },
    );
    agent(store, 1);
    store.get(1)!.asleep = true;
    const task = add('Review the login PR', 'reviewer');

    await vi.advanceTimersByTimeAsync(0);
    expect(woken).toHaveLength(1);
    expect(woken[0].id).toBe(1);
    expect(woken[0].prompt).toContain('Review the login PR');
    expect(launched).toEqual([]);
    expect(stateOf(task.id)).toMatchObject({ state: 'doing', agentId: 1 });

    // The resumed session starts on it: no paste on top once its CLI is up.
    await vi.advanceTimersByTimeAsync(BOOT * 2);
    expect(delivered).toEqual([]);
    status(1, 'active');
    status(1, 'waiting');
    expect(stateOf(task.id)?.state).toBe('done');
  });

  it('a woken agent picks up the next task of its role once up', async () => {
    const { store, delivered, status, add } = setup({ 1: 'reviewer' });
    agent(store, 1);
    status(1, 'waiting');
    store.get(1)!.asleep = true;
    store.broadcast({ type: 'agentAsleep', id: 1, asleep: true });
    store.get(1)!.asleep = false;
    store.broadcast({ type: 'agentAsleep', id: 1, asleep: false }); // pressed awake
    add('Second review', 'reviewer');

    await vi.advanceTimersByTimeAsync(BOOT);
    expect(delivered.map((d) => d.id)).toEqual([1]);
  });

  it('a task left doing by an agent that fell asleep with the server goes back to it', async () => {
    const { store, woken, add } = setup({ 1: 'reviewer' }, { palettes: { 1: 7 } });
    agent(store, 1);
    store.get(1)!.asleep = true;
    const task = add('Review', 'reviewer');
    changeTasks(
      () => {},
      (tasks) => tasks.map((t) => (t.id === task.id ? { ...t, state: 'doing', agentId: 1 } : t)),
    );
    await vi.advanceTimersByTimeAsync(BOOT + 1);
    expect(woken.map((w) => w.id)).toEqual([1]);
    expect(stateOf(task.id)).toMatchObject({ state: 'doing', agentId: 1 });
  });

  it('takes the tasks of any of its roles', async () => {
    const { store, dispatcher, delivered, status, add } = setup({ 1: ['frontend', 'reviewer'] });
    agent(store, 1);
    status(1, 'waiting');
    add('Review the PR', 'Reviewer');
    await vi.advanceTimersByTimeAsync(PICKUP);
    expect(delivered.map((d) => d.id)).toEqual([1]);
    status(1, 'active');
    status(1, 'waiting');
    add('Fix the header', 'frontend');
    await vi.advanceTimersByTimeAsync(PICKUP);
    expect(delivered.map((d) => d.id)).toEqual([1, 1]);
    dispatcher.dispose();
  });

  it('launches one free character per task, never one already at work', async () => {
    const { store, dispatcher, launched, status, add } = setup(
      { 1: 'reviewer' },
      { launch: true, characters: { reviewer: [7, 8] }, palettes: { 1: 7 } },
    );
    agent(store, 1);
    status(1, 'active'); // at work on something of its own
    const first = add('Review the PR', 'reviewer');
    const second = add('Review the docs', 'reviewer');
    await vi.advanceTimersByTimeAsync(0);
    expect(launched.map((l) => l.palette)).toEqual([8]); // 7 is at work: never a second copy
    expect(stateOf(first.id)).toMatchObject({ state: 'doing', agentId: 50 });
    expect(stateOf(second.id)?.state).toBe('todo'); // nobody free: it waits

    // The busy one finishes: it takes the waiting task, nothing new is launched.
    status(1, 'waiting');
    await vi.advanceTimersByTimeAsync(PICKUP);
    expect(stateOf(second.id)).toMatchObject({ state: 'doing', agentId: 1 });
    expect(launched).toHaveLength(1);
    dispatcher.dispose();
  });

  it('launches nobody for a task a free agent of its role will take', async () => {
    const { store, dispatcher, launched, delivered, status, add } = setup(
      { 1: 'reviewer' },
      { launch: true, characters: { reviewer: [7, 8] }, palettes: { 1: 7 } },
    );
    agent(store, 1);
    status(1, 'waiting'); // done: free
    add('Review the PR', 'reviewer');
    await vi.advanceTimersByTimeAsync(PICKUP);
    expect(launched).toEqual([]);
    expect(delivered.map((d) => d.id)).toEqual([1]);
    dispatcher.dispose();
  });

  it('a reset session hands its task back to To do, then takes the next one once up', async () => {
    const { store, dispatcher, delivered, status, add } = setup({ 1: 'reviewer' });
    agent(store, 1);
    status(1, 'waiting');
    const task = add('Review the PR', 'reviewer');
    await vi.advanceTimersByTimeAsync(PICKUP);
    expect(stateOf(task.id)).toMatchObject({ state: 'doing', agentId: 1 });

    store.broadcast({ type: 'agentSessionReset', id: 1 });
    expect(stateOf(task.id)?.state).toBe('todo');
    await vi.advanceTimersByTimeAsync(BOOT);
    // the fresh session gets it again, from the start
    expect(delivered.map((d) => d.id)).toEqual([1, 1]);
    expect(stateOf(task.id)).toMatchObject({ state: 'doing', agentId: 1 });
    dispatcher.dispose();
  });

  it('hands a labelled ticket only to an agent whose roles hold every label', async () => {
    const { store, dispatcher, delivered, status, addTicket } = setup({
      1: 'dev',
      2: ['dev', 'pixel'],
    });
    agent(store, 1);
    agent(store, 2);
    status(1, 'waiting');
    status(2, 'waiting');
    const ticket = addTicket('Fix the sprite', ['Dev', 'Pixel']);
    await vi.advanceTimersByTimeAsync(BOOT + PICKUP);
    expect(delivered.map((d) => d.id)).toEqual([2]);
    expect(stateOf(ticket.id)).toMatchObject({ state: 'doing', agentId: 2 });

    // "dev" alone: any dev.
    addTicket('Bump a dependency', ['dev']);
    await vi.advanceTimersByTimeAsync(PICKUP);
    expect(delivered.map((d) => d.id)).toEqual([2, 1]);
    dispatcher.dispose();
  });

  it('launches a character fitting every label when no agent in the office takes the ticket', async () => {
    const { dispatcher, launched, addTicket } = setup(
      {},
      { launch: true, characters: { dev: [3, 4], pixel: [4] } },
    );
    const ticket = addTicket('Fix the sprite', ['dev', 'pixel']);
    await vi.advanceTimersByTimeAsync(0);
    expect(launched.map((l) => l.palette)).toEqual([4]);
    expect(launched[0].prompt).toContain('Fix the sprite');
    expect(stateOf(ticket.id)?.state).toBe('doing');
    dispatcher.dispose();
  });

  it('launches a character with a role for a task needing none, when no agent is free', async () => {
    const { dispatcher, launched, add } = setup(
      {},
      { launch: true, characters: { reviewer: [7] } },
    );
    add('Anything');
    await vi.advanceTimersByTimeAsync(0);
    expect(launched.map((l) => l.palette)).toEqual([7]);
    dispatcher.dispose();
  });

  it('pastes a task so a newline never submits it early', () => {
    expect(pastedText('a\nb')).toBe('\x1b[200~a\nb\x1b[201~');
    expect(pastedText('x\x1b[201~y')).toBe('\x1b[200~x[201~y\x1b[201~');
  });
});
