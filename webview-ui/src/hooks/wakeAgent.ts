import type { OfficeState } from '../office/engine/officeState.js';
import { transport } from '../transport/index.js';

/**
 * A press on a sleeping agent (its character, card or running conversation) wakes it: the
 * server resumes its session in a new terminal. `expectLaunch` arms the drawer, so the
 * terminal that opens is shown like a fresh launch. False when the agent is awake.
 */
export function wakeIfAsleep(
  officeState: OfficeState,
  agentId: number,
  expectLaunch: () => void,
): boolean {
  if (!officeState.characters.get(agentId)?.asleep) return false;
  expectLaunch();
  transport.send({ type: 'wakeAgent', id: agentId });
  return true;
}
