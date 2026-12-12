/**
 * The characters' stars as the server last sent them (rewardsLoaded), outside React like the
 * task board's store. The server owns them (rewards.json): the office never edits its copy,
 * it asks (rewardCharacter) and redraws from the answer, so every office shows the same stars.
 *
 * Also the "pulse" of the last change per character (which way, when), derived when an
 * answer differs from what was shown: the star on the card and the name tag pops or sags
 * for it, whichever office made the change.
 */

import { useSyncExternalStore } from 'react';

import { parseRewards, type Rewards } from '../../../core/src/rewards.js';

export interface RewardPulse {
  delta: 1 | -1;
  /** Distinct per change, so an animation keyed by it replays. */
  seq: number;
  at: number;
}

/** True while a change's animation should still play (kept out of the components, which
 *  must render purely). */
export const pulseIsFresh = (pulse: RewardPulse | undefined, windowMs: number): boolean =>
  pulse !== undefined && Date.now() - pulse.at < windowMs;

/** The clock, for the card's "3d ago" (a component may not read it while rendering). */
export const nowMs = (): number => Date.now();

let rewards: Rewards = {};
let pulses: Readonly<Record<string, RewardPulse>> = {};
let loaded = false;
let seq = 0;
const listeners = new Set<() => void>();

/** Take a rewards message (useExtensionMessages). Returns whether it was one. */
export function handleRewardMessage(msg: { type?: unknown; rewards?: unknown }): boolean {
  if (msg.type !== 'rewardsLoaded') return false;
  const next = parseRewards(msg.rewards);
  if (!next) return true;
  // The first answer (and a reconnect's repeat) is the state, not a change to celebrate.
  if (loaded) {
    const changed: Record<string, RewardPulse> = { ...pulses };
    for (const id of new Set([...Object.keys(rewards), ...Object.keys(next)])) {
      const diff = (next[id]?.stars ?? 0) - (rewards[id]?.stars ?? 0);
      if (diff !== 0) changed[id] = { delta: diff > 0 ? 1 : -1, seq: ++seq, at: Date.now() };
    }
    pulses = changed;
  }
  loaded = true;
  rewards = next;
  for (const listener of listeners) listener();
  return true;
}

/** The message asking for a star (+1) or one less (-1), with the reason typed with it. */
export function rewardMessage(characterId: string, delta: 1 | -1, reason?: string) {
  const text = reason?.trim();
  return {
    type: 'rewardCharacter' as const,
    characterId,
    delta,
    ...(text ? { reason: text } : {}),
  };
}

export function subscribeRewards(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getRewards = (): Readonly<Rewards> => rewards;
export const getRewardPulses = (): Readonly<Record<string, RewardPulse>> => pulses;

/** Every character's stars; re-renders on every rewardsLoaded. */
export function useRewards(): Readonly<Rewards> {
  return useSyncExternalStore(subscribeRewards, getRewards);
}

/** The pulse of each character's last change. */
export function useRewardPulses(): Readonly<Record<string, RewardPulse>> {
  return useSyncExternalStore(subscribeRewards, getRewardPulses);
}
