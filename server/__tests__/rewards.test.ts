import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  applyReward,
  lastReward,
  MAX_REWARD_HISTORY,
  MAX_REWARD_REASON_LENGTH,
  MAX_STARS,
  parseRewards,
  starsOf,
} from '../../core/src/rewards.js';
import {
  changeRewards,
  getRewards,
  handleRewardClientMessage,
  rewardCharacter,
  rewardsLoadedMessage,
} from '../src/rewards/rewards.js';

const ADA = 'c-ada';
const BOB = 'c-bob';

const rewardsFile = () => path.join(os.homedir(), '.pixel-agents', 'rewards.json');
const onDisk = () => JSON.parse(fs.readFileSync(rewardsFile(), 'utf-8'));

describe('reward rules (core/src/rewards.ts)', () => {
  it('keeps the good characters of a damaged file and drops the bad entries', () => {
    const parsed = parseRewards({
      [ADA]: {
        stars: 3,
        history: [
          { delta: 1, at: 20, reason: '  shipped\n the   fix ' },
          { delta: 1, at: 10 },
          { delta: 2, at: 30 }, // not +1 / -1
          { delta: -1, at: 'soon' }, // no time
          'junk',
        ],
      },
      [BOB]: { stars: 'many', history: [] }, // no whole total
      'not an id!': { stars: 2, history: [] },
      'c-cat': { stars: 1.5, history: [] },
      'c-dan': 7,
      'c-eve': { stars: 0, history: [] }, // nothing to remember
    });
    expect(parsed).toEqual({
      [ADA]: {
        stars: 3,
        history: [
          { delta: 1, at: 10 },
          { delta: 1, at: 20, reason: 'shipped the fix' },
        ],
      },
    });
    expect(parseRewards(null)).toBeNull();
    expect(parseRewards([])).toBeNull();
    expect(parseRewards({})).toEqual({});
  });

  it('clamps a hand-edited total to the floor and the cap, and keeps the newest history', () => {
    const history = Array.from({ length: MAX_REWARD_HISTORY + 5 }, (_, i) => ({
      delta: 1,
      at: i + 1,
    }));
    const parsed = parseRewards({
      [ADA]: { stars: 1000, history },
      [BOB]: { stars: -4, history: [{ delta: -1, at: 5 }] },
    })!;
    expect(parsed[ADA].stars).toBe(MAX_STARS);
    expect(parsed[ADA].history).toHaveLength(MAX_REWARD_HISTORY);
    expect(parsed[ADA].history[MAX_REWARD_HISTORY - 1].at).toBe(MAX_REWARD_HISTORY + 5);
    expect(parsed[BOB].stars).toBe(0);
  });

  it('adds and removes one star at a time, with a short single-line reason', () => {
    const one = applyReward(undefined, 1, ' great\nwork ', 100)!;
    expect(one).toEqual({ stars: 1, history: [{ delta: 1, reason: 'great work', at: 100 }] });
    const two = applyReward(one, 1, undefined, 200)!;
    const scolded = applyReward(two, -1, 'x'.repeat(500), 300)!;
    expect(scolded.stars).toBe(1);
    expect(lastReward(scolded)?.reason).toHaveLength(MAX_REWARD_REASON_LENGTH);
    expect(lastReward(scolded)?.at).toBe(300);
    expect(applyReward(one, 2, undefined, 1)).toBeNull();
    expect(applyReward(one, 'up', undefined, 1)).toBeNull();
  });

  it('never goes below 0 or above the cap, and a refusal leaves no history', () => {
    expect(applyReward(undefined, -1, 'bad', 1)).toBeNull();
    const full = { stars: MAX_STARS, history: [] };
    expect(applyReward(full, 1, undefined, 1)).toBeNull();
    expect(applyReward(full, -1, undefined, 1)?.stars).toBe(MAX_STARS - 1);
  });

  it('keeps only the newest history entries while the total goes on', () => {
    let reward = undefined as ReturnType<typeof applyReward> | undefined;
    for (let i = 1; i <= MAX_REWARD_HISTORY + 3; i++) {
      reward = applyReward(reward ?? undefined, 1, undefined, i)!;
    }
    expect(reward!.stars).toBe(MAX_REWARD_HISTORY + 3);
    expect(reward!.history).toHaveLength(MAX_REWARD_HISTORY);
    expect(reward!.history[0].at).toBe(4);
  });

  it('reads a total by character id', () => {
    const rewards = { [ADA]: { stars: 4, history: [] } };
    expect(starsOf(rewards, ADA)).toBe(4);
    expect(starsOf(rewards, BOB)).toBe(0);
    expect(starsOf(rewards, undefined)).toBe(0);
  });
});

describe('rewards.json (server/src/rewards/rewards.ts)', () => {
  beforeEach(() => {
    changeRewards(
      () => {},
      () => ({}),
    );
  });

  it('rewards and scolds a character, writing the file and broadcasting the whole state', () => {
    const broadcast = vi.fn();
    expect(rewardCharacter(broadcast, ADA, 1, 'shipped it', 1000)).toBe(true);
    expect(rewardCharacter(broadcast, ADA, 1, undefined, 2000)).toBe(true);
    expect(rewardCharacter(broadcast, BOB, 1, undefined, 3000)).toBe(true);
    expect(rewardCharacter(broadcast, ADA, -1, 'broke the build', 4000)).toBe(true);

    expect(getRewards()[ADA].stars).toBe(1);
    expect(getRewards()[BOB].stars).toBe(1);
    expect(onDisk()[ADA]).toEqual({
      stars: 1,
      history: [
        { delta: 1, reason: 'shipped it', at: 1000 },
        { delta: 1, at: 2000 },
        { delta: -1, reason: 'broke the build', at: 4000 },
      ],
    });
    expect(broadcast).toHaveBeenCalledTimes(4);
    expect(broadcast).toHaveBeenLastCalledWith(rewardsLoadedMessage());
    expect(rewardsLoadedMessage().rewards[ADA].stars).toBe(1);
  });

  it('refuses what the rules refuse, without writing or broadcasting', () => {
    const broadcast = vi.fn();
    expect(rewardCharacter(broadcast, ADA, -1)).toBe(false); // the floor
    expect(rewardCharacter(broadcast, 'not an id!', 1)).toBe(false);
    expect(rewardCharacter(broadcast, undefined, 1)).toBe(false);
    expect(rewardCharacter(broadcast, ADA, 5)).toBe(false);
    expect(broadcast).not.toHaveBeenCalled();
    expect(getRewards()).toEqual({});

    for (let i = 0; i < MAX_STARS; i++) rewardCharacter(() => {}, ADA, 1);
    expect(rewardCharacter(broadcast, ADA, 1)).toBe(false); // the cap
    expect(getRewards()[ADA].stars).toBe(MAX_STARS);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('survives a restart: the file read again gives the same stars', () => {
    rewardCharacter(() => {}, ADA, 1, 'first', 1);
    rewardCharacter(() => {}, ADA, 1, 'second', 2);
    // a new server reads the file, not the previous process's cache
    expect(parseRewards(onDisk())).toEqual(getRewards());
    expect(parseRewards(onDisk())![ADA].stars).toBe(2);
  });

  it('answers the client message, and only that one', () => {
    const broadcast = vi.fn();
    expect(
      handleRewardClientMessage(
        { type: 'rewardCharacter', characterId: ADA, delta: 1, reason: 'nice' },
        broadcast,
      ),
    ).toBe(true);
    expect(getRewards()[ADA].history[0].reason).toBe('nice');
    expect(handleRewardClientMessage({ type: 'addTask' }, broadcast)).toBe(false);
    // a malformed message changes nothing
    expect(
      handleRewardClientMessage({ type: 'rewardCharacter', characterId: 7, delta: 1 }, broadcast),
    ).toBe(true);
    expect(broadcast).toHaveBeenCalledTimes(1);
  });
});
