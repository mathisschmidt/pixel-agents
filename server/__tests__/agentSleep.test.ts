import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAgentState } from '../src/agentState.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { addTask, changeTasks, updateTask } from '../src/taskBoard/taskBoard.js';
import { AgentSleepScheduler } from '../src/terminal/agentSleep.js';

const AFTER = 10_000;

function setup(afterMs = AFTER) {
  const store = new AgentStateStore();
  const slept: number[] = [];
  const processes = new Set<number>();
  const add = (id: number) => {
    processes.add(id);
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
  };
  const scheduler = new AgentSleepScheduler(
    store,
    (id) => {
      slept.push(id);
      store.get(id)!.asleep = true;
      return true;
    },
    (id) => processes.has(id),
    afterMs,
  );
  const status = (id: number, status: 'active' | 'waiting', awaitingInput?: boolean) =>
    store.broadcast({ type: 'agentStatus', id, status, awaitingInput });
  return { store, scheduler, slept, processes, add, status };
}

describe('AgentSleepScheduler', () => {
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

  it('puts an agent to sleep once it stayed Done long enough', async () => {
    const { add, status, slept } = setup();
    add(1);
    status(1, 'waiting');
    await vi.advanceTimersByTimeAsync(AFTER - 1);
    expect(slept).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(slept).toEqual([1]);
  });

  it('a fresh agent nobody uses falls asleep too', async () => {
    const { add, slept } = setup();
    add(1);
    await vi.advanceTimersByTimeAsync(AFTER);
    expect(slept).toEqual([1]);
  });

  it('work restarts the countdown, and a working agent never sleeps', async () => {
    const { add, status, slept } = setup();
    add(1);
    status(1, 'waiting');
    await vi.advanceTimersByTimeAsync(AFTER - 1);
    status(1, 'active');
    await vi.advanceTimersByTimeAsync(AFTER * 3);
    expect(slept).toEqual([]);
    status(1, 'waiting');
    await vi.advanceTimersByTimeAsync(AFTER);
    expect(slept).toEqual([1]);
  });

  it('never puts to sleep an agent waiting on the user, or asking for a permission', async () => {
    const { add, status, store, slept } = setup();
    add(1);
    add(2);
    status(1, 'waiting', true);
    status(2, 'waiting');
    store.broadcast({ type: 'agentToolPermission', id: 2 });
    await vi.advanceTimersByTimeAsync(AFTER * 2);
    expect(slept).toEqual([]);
  });

  it('keeps awake an agent holding a task, or with a tool still running', async () => {
    const { add, status, store, slept } = setup();
    add(1);
    add(2);
    const task = addTask(() => {}, { title: 'Review', role: 'reviewer' })!;
    updateTask(() => {}, task.id, { state: 'doing', agentId: 1 });
    store.get(2)!.activeToolIds.add('tool-1');
    status(1, 'waiting');
    status(2, 'waiting');
    await vi.advanceTimersByTimeAsync(AFTER);
    expect(slept).toEqual([]);
  });

  it('leaves alone sessions the office only watches, and never sleeps with 0', async () => {
    const watched = setup();
    watched.add(1);
    watched.processes.delete(1);
    watched.status(1, 'waiting');
    await vi.advanceTimersByTimeAsync(AFTER);
    expect(watched.slept).toEqual([]);

    const never = setup(0);
    never.add(2);
    never.status(2, 'waiting');
    await vi.advanceTimersByTimeAsync(AFTER * 10);
    expect(never.slept).toEqual([]);
  });

  it('a woken agent with nothing to do may fall asleep again', async () => {
    const { add, store, slept } = setup();
    add(1);
    await vi.advanceTimersByTimeAsync(AFTER);
    store.get(1)!.asleep = false;
    store.broadcast({ type: 'agentAsleep', id: 1, asleep: false });
    await vi.advanceTimersByTimeAsync(AFTER);
    expect(slept).toEqual([1, 1]);
  });
});
