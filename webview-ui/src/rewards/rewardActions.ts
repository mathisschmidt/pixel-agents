import { transport } from '../transport/index.js';
import { rewardMessage } from './rewardStore.js';

/** Ask the server for a star (+1) or one less (-1). The office never edits its own copy: it
 *  redraws from the rewardsLoaded that answers (rewardStore.ts). */
export function sendReward(characterId: string, delta: 1 | -1, reason?: string): void {
  transport.send(rewardMessage(characterId, delta, reason));
}
