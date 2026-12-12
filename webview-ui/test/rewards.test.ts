import { describe, expect, it } from 'vitest';

import type { Task } from '../../core/src/messages.js';
import { applyReward } from '../../core/src/rewards.js';
import type { Character } from '../src/office/types.js';
import {
  CARD_STATUS_TEXT,
  cardStatus,
  currentTask,
  lastRewardSummary,
  tasksDone,
} from '../src/rewards/cardInfo.js';
import {
  getRewardPulses,
  getRewards,
  handleRewardMessage,
  pulseIsFresh,
  rewardMessage,
} from '../src/rewards/rewardStore.js';

const task = (over: Partial<Task>): Task => ({
  id: 't',
  title: 'Write it',
  details: '',
  state: 'todo',
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const state = (over: Partial<Character>) =>
  ({ asleep: false, bubbleType: null, isActive: false, ...over }) as Character;

describe('character card info', () => {
  it('names the status in the card words', () => {
    expect(cardStatus(state({ asleep: true, isActive: true }))).toBe('asleep');
    expect(cardStatus(state({ bubbleType: 'permission' }))).toBe('waiting');
    expect(cardStatus(state({ bubbleType: 'waiting', waitingAwaitingInput: true }))).toBe(
      'waiting',
    );
    expect(cardStatus(state({ bubbleType: 'waiting' }))).toBe('done');
    expect(cardStatus(state({ isActive: true }))).toBe('active');
    expect(cardStatus(state({}))).toBe('idle');
    expect(CARD_STATUS_TEXT.asleep).toBe('Asleep');
  });

  it('finds the task an agent works on and counts the ones it finished', () => {
    const tasks = [
      task({ id: 'a', state: 'done', agentId: 3 }),
      task({ id: 'b', state: 'done', agentId: 3 }),
      task({ id: 'c', state: 'done', agentId: 4 }),
      task({ id: 'd', state: 'doing', agentId: 3, title: 'Now' }),
      task({ id: 'e', state: 'todo' }),
    ];
    expect(currentTask(tasks, 3)?.title).toBe('Now');
    expect(currentTask(tasks, 4)).toBeUndefined();
    expect(tasksDone(tasks, 3)).toBe(2);
    expect(tasksDone(tasks, 9)).toBe(0);
  });

  it('summarises the newest star change', () => {
    const reward = applyReward(
      applyReward(undefined, 1, 'first', 10) ?? undefined,
      -1,
      'late',
      20,
    )!;
    expect(lastRewardSummary(reward, (at) => `t${at}`)).toEqual({
      delta: -1,
      when: 't20',
      reason: 'late',
    });
    expect(lastRewardSummary(undefined, () => '')).toBeNull();
  });
});

describe('reward store', () => {
  it('builds the ask for the server, never an edit, with the reason trimmed and only when typed', () => {
    expect([
      rewardMessage('c-ada', 1, '  well done '),
      rewardMessage('c-ada', -1, '   '),
      rewardMessage('c-ada', 1),
    ]).toEqual([
      { type: 'rewardCharacter', characterId: 'c-ada', delta: 1, reason: 'well done' },
      { type: 'rewardCharacter', characterId: 'c-ada', delta: -1 },
      { type: 'rewardCharacter', characterId: 'c-ada', delta: 1 },
    ]);
  });

  it('pulses a change but not the first state, and ignores other messages', () => {
    expect(handleRewardMessage({ type: 'tasksLoaded' })).toBe(false);
    // the first answer is the state, not a change to celebrate
    handleRewardMessage({ type: 'rewardsLoaded', rewards: { 'c-ada': { stars: 2, history: [] } } });
    expect(getRewards()['c-ada'].stars).toBe(2);
    expect(getRewardPulses()).toEqual({});

    handleRewardMessage({ type: 'rewardsLoaded', rewards: { 'c-ada': { stars: 3, history: [] } } });
    const given = getRewardPulses()['c-ada'];
    expect(given.delta).toBe(1);
    // the same state again (a reconnect's resync) is no new pulse
    handleRewardMessage({ type: 'rewardsLoaded', rewards: { 'c-ada': { stars: 3, history: [] } } });
    expect(getRewardPulses()['c-ada'].seq).toBe(given.seq);

    handleRewardMessage({ type: 'rewardsLoaded', rewards: {} });
    expect(getRewardPulses()['c-ada'].delta).toBe(-1);
    expect(getRewardPulses()['c-ada'].seq).toBeGreaterThan(given.seq);
  });

  it('keeps the last state when an answer is not valid', () => {
    handleRewardMessage({ type: 'rewardsLoaded', rewards: { 'c-bob': { stars: 1, history: [] } } });
    expect(handleRewardMessage({ type: 'rewardsLoaded', rewards: 'junk' })).toBe(true);
    expect(getRewards()['c-bob'].stars).toBe(1);
  });

  it('plays an animation only for a moment after the change', () => {
    expect(pulseIsFresh({ delta: 1, seq: 1, at: Date.now() }, 600)).toBe(true);
    expect(pulseIsFresh({ delta: 1, seq: 1, at: Date.now() - 5000 }, 600)).toBe(false);
    expect(pulseIsFresh(undefined, 600)).toBe(false);
  });
});
