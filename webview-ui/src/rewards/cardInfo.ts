/**
 * What a character card says about an agent (pure, DOM-free): its status in the four words
 * the card uses, the task it works on and how many it finished, and the date of its last
 * star. The card draws these; the rules live here so they can be tested.
 */

import type { Task } from '../../../core/src/messages.js';
import type { CharacterReward } from '../../../core/src/rewards.js';
import { lastReward } from '../../../core/src/rewards.js';
import type { Character } from '../office/types.js';

export type CardStatus = 'active' | 'done' | 'waiting' | 'asleep' | 'idle';

/** The card's words for each status. */
export const CARD_STATUS_TEXT: Readonly<Record<CardStatus, string>> = {
  active: 'Active',
  done: 'Done',
  waiting: 'Waiting',
  asleep: 'Asleep',
  idle: 'Idle',
};

/** Asleep; waiting (on the user: a question or a permission); done (finished its turn);
 *  active (working); else idle. */
export function cardStatus(
  ch: Pick<Character, 'asleep' | 'bubbleType' | 'waitingAwaitingInput' | 'isActive'>,
): CardStatus {
  if (ch.asleep) return 'asleep';
  if (ch.bubbleType === 'permission') return 'waiting';
  if (ch.bubbleType === 'waiting') return ch.waitingAwaitingInput ? 'waiting' : 'done';
  return ch.isActive ? 'active' : 'idle';
}

/** The task the agent is working on (or waiting on the user for), if any. */
export function currentTask(tasks: readonly Task[], agentId: number): Task | undefined {
  return tasks.find((t) => t.agentId === agentId && (t.state === 'doing' || t.state === 'waiting'));
}

/** How many tasks the agent finished. */
export function tasksDone(tasks: readonly Task[], agentId: number): number {
  return tasks.filter((t) => t.agentId === agentId && t.state === 'done').length;
}

/** "+1 3d ago"-style summary of the newest star change, or null when there is none. */
export function lastRewardSummary(
  reward: CharacterReward | undefined,
  ago: (at: number) => string,
): { delta: 1 | -1; when: string; reason?: string } | null {
  const last = lastReward(reward);
  if (!last) return null;
  return { delta: last.delta, when: ago(last.at), reason: last.reason };
}
