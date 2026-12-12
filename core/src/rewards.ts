/**
 * Rewards (pure): the stars a character has earned, by its permanent id, and the rules for
 * changing them. A character keeps its stars through sleep, reset, relaunch and wake: they
 * belong to the character, not to an agent's session. The server owns the file
 * (rewards.json); this is its parsing, validation and arithmetic, shared with the office.
 */

import { isRecord } from './isRecord.js';
import type { CharacterReward, RewardEntry } from './messages.js';
import { isCharacterId } from './skills.js';

/** Stars never go below this (a character can be scolded down to nothing, not into debt). */
export const MIN_STARS = 0;
/** The most stars a character can hold (two digits on its name tag). */
export const MAX_STARS = 99;
/** How many history entries a character keeps (the newest). */
export const MAX_REWARD_HISTORY = 20;
/** The longest reason typed with a star. */
export const MAX_REWARD_REASON_LENGTH = 80;
/** The most characters rewards.json holds (the cast's own limit is far lower). */
export const MAX_REWARDED_CHARACTERS = 500;

/** Every rewarded character's stars, by permanent id. */
export type { CharacterReward, RewardEntry };

export type Rewards = Record<string, CharacterReward>;

/** A reason typed by the user: one line, trimmed, cut. Undefined when nothing is left. */
export function cleanReason(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const reason = value.replace(/\s+/g, ' ').trim().slice(0, MAX_REWARD_REASON_LENGTH).trim();
  return reason || undefined;
}

function parseEntry(value: unknown): RewardEntry | null {
  if (!isRecord(value)) return null;
  const { delta, at } = value;
  if (delta !== 1 && delta !== -1) return null;
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return null;
  const entry: RewardEntry = { delta, at };
  const reason = cleanReason(value.reason);
  if (reason) entry.reason = reason;
  return entry;
}

/**
 * rewards.json's content from a loose value. A bad entry is dropped, not the file: an id
 * that is not a character id, a record without a whole-number total, a malformed history
 * entry. A total outside the floor and the cap is clamped. Null only when `value` is not an
 * object at all.
 */
export function parseRewards(value: unknown): Rewards | null {
  if (!isRecord(value)) return null;
  const out: Rewards = {};
  for (const [characterId, raw] of Object.entries(value)) {
    if (Object.keys(out).length >= MAX_REWARDED_CHARACTERS) break;
    if (!isCharacterId(characterId) || !isRecord(raw)) continue;
    if (typeof raw.stars !== 'number' || !Number.isInteger(raw.stars)) continue;
    const history = (Array.isArray(raw.history) ? raw.history : [])
      .map(parseEntry)
      .filter((e): e is RewardEntry => e !== null)
      .sort((a, b) => a.at - b.at)
      .slice(-MAX_REWARD_HISTORY);
    const stars = Math.min(MAX_STARS, Math.max(MIN_STARS, raw.stars));
    if (stars === 0 && history.length === 0) continue;
    out[characterId] = { stars, history };
  }
  return out;
}

/** A character's stars (0 when it has none). */
export const starsOf = (rewards: Rewards, characterId: string | undefined): number =>
  (characterId !== undefined && rewards[characterId]?.stars) || 0;

/** The newest history entry, when there is one. */
export const lastReward = (reward: CharacterReward | undefined): RewardEntry | undefined =>
  reward?.history[reward.history.length - 1];

/**
 * `reward` after one more star (`delta` +1) or one less (-1), with `reason` typed with it.
 * Null when the change is refused: not a +1 / -1, or already at the floor or the cap (a
 * refused change leaves no history entry, so the log only says what happened).
 */
export function applyReward(
  reward: CharacterReward | undefined,
  delta: unknown,
  reason: unknown,
  at: number,
): CharacterReward | null {
  if (delta !== 1 && delta !== -1) return null;
  const stars = reward?.stars ?? 0;
  const next = stars + delta;
  if (next < MIN_STARS || next > MAX_STARS) return null;
  const entry: RewardEntry = { delta, at };
  const cleaned = cleanReason(reason);
  if (cleaned) entry.reason = cleaned;
  return { stars: next, history: [...(reward?.history ?? []), entry].slice(-MAX_REWARD_HISTORY) };
}
