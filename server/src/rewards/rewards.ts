/**
 * The characters' stars: ~/.pixel-agents/rewards.json, shared by every office on the host
 * (both surfaces, several of either) and hand-editable. Stars belong to the CHARACTER (its
 * permanent id), not to an agent's session, so they outlive sleep, reset, relaunch and wake.
 * The ONE owner of the file: every change goes through changeRewards, which writes it and
 * broadcasts the whole state, so every office follows. The rules (floor 0, cap 99, history,
 * validation) are core's rewards.ts.
 */

import type { RewardsLoaded } from '../../../core/src/messages.js';
import { applyReward, parseRewards, type Rewards } from '../../../core/src/rewards.js';
import { isCharacterId } from '../../../core/src/skills.js';
import { REWARDS_FILE_NAME } from '../constants.js';
import {
  cachedJsonFile,
  type JsonFileWatcher,
  watchJsonFile,
  writeJsonAtomic,
} from '../jsonFileWatcher.js';

type Broadcast = (message: Record<string, unknown>) => void;

/** rewards.json. Absent means nobody has a star. */
const rewardsFile = cachedJsonFile<Rewards>({
  fileName: REWARDS_FILE_NAME,
  label: 'rewards',
  parse: parseRewards,
  fallback: () => ({}),
});

export function getRewards(): Readonly<Rewards> {
  return rewardsFile.get();
}

export function rewardsLoadedMessage(): RewardsLoaded {
  return { type: 'rewardsLoaded', rewards: { ...getRewards() } };
}

/**
 * Apply `change` to the stars: it gets a copy and returns the new state, or null for
 * "nothing to do". Written, cached, then broadcast. False when nothing changed or the write
 * failed (logged; the file and every office stay as they were).
 */
export function changeRewards(
  broadcast: Broadcast,
  change: (rewards: Rewards) => Rewards | null,
): boolean {
  const next = change({ ...getRewards() });
  if (!next) return false;
  try {
    writeJsonAtomic(rewardsFile.path(), next);
  } catch (err) {
    console.error('[Pixel Agents] Failed to write rewards:', err);
    return false;
  }
  rewardsFile.set(next);
  broadcast({ ...rewardsLoadedMessage() });
  return true;
}

/**
 * Give `characterId` a star (`delta` 1) or take one (-1), with an optional reason. False
 * when refused: not a character id, not +1 / -1, or already at the floor (0) or the cap.
 */
export function rewardCharacter(
  broadcast: Broadcast,
  characterId: unknown,
  delta: unknown,
  reason?: unknown,
  now = Date.now(),
): boolean {
  if (!isCharacterId(characterId)) return false;
  return changeRewards(broadcast, (rewards) => {
    const next = applyReward(rewards[characterId], delta, reason, now);
    if (!next) return null;
    const out = { ...rewards };
    // A character back to nothing, with nothing to say, leaves the file (parse drops it too).
    if (next.stars === 0 && next.history.length === 0) delete out[characterId];
    else out[characterId] = next;
    return out;
  });
}

/**
 * The stars' client message (rewardCharacter), shared by both surfaces. True when `msg` was
 * one. A refused change answers nothing: the office redraws only from rewardsLoaded.
 */
export function handleRewardClientMessage(
  msg: Record<string, unknown>,
  broadcast: Broadcast,
): boolean {
  if (msg.type !== 'rewardCharacter') return false;
  rewardCharacter(broadcast, msg.characterId, msg.delta, msg.reason);
  return true;
}

/** Follow rewards.json when another process (the other surface, a hand edit) changes it. */
export function watchRewards(broadcast: Broadcast): JsonFileWatcher {
  return watchJsonFile(rewardsFile.path(), 'rewards', (value) => {
    const rewards = parseRewards(value);
    if (!rewards) return;
    rewardsFile.set(rewards);
    broadcast({ ...rewardsLoadedMessage() });
  });
}
