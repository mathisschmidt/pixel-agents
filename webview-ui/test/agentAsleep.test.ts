/**
 * An agent asleep (its process ended by the office) goes back to its chair and dozes there
 * under a Zz bubble, the seated frame, until it wakes. Waking leaves it free to stand up.
 * And the monitor's numbers come out as number words the pixel font draws.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { beforeAll, test } from 'vitest';

import {
  formatBytes,
  formatShare,
  formatTokens,
  formatUptime,
  sortAgents,
} from '../src/monitor/monitorFormat.js';
import { OfficeState } from '../src/office/engine/officeState.js';
import type { LoadedAssetData } from '../src/office/layout/furnitureCatalog.js';
import { buildDynamicCatalog } from '../src/office/layout/furnitureCatalog.js';
import type { OfficeLayout } from '../src/office/types.js';
import { CharacterState, TileType } from '../src/office/types.js';

beforeAll(() => {
  const chair: LoadedAssetData['catalog'][number] = {
    id: 'TEST_CHAIR',
    label: 'chair',
    category: 'chairs',
    width: 16,
    height: 16,
    footprintW: 1,
    footprintH: 1,
    isDesk: false,
  };
  assert.ok(buildDynamicCatalog({ catalog: [chair], sprites: { TEST_CHAIR: [['c']] } }));
});

function layoutWithChair(): OfficeLayout {
  const cols = 8;
  const rows = 6;
  return {
    version: 1,
    cols,
    rows,
    tiles: new Array<TileType>(cols * rows).fill(TileType.FLOOR_1),
    furniture: [{ uid: 'a', type: 'TEST_CHAIR', col: 1, row: 1 }],
  };
}

function run(os: OfficeState, seconds: number): void {
  for (let t = 0; t < seconds; t += 1 / 30) os.update(1 / 30);
}

test('an agent asleep walks back to its chair and dozes there', () => {
  const os = new OfficeState(layoutWithChair());
  os.addAgent(1, undefined, undefined, 'a', true);
  const ch = os.characters.get(1)!;
  os.setAgentActive(1, false);
  run(os, 0.1);
  assert.equal(ch.state, CharacterState.IDLE, 'its turn over, it stood up');

  os.setAgentAsleep(1, true);
  assert.equal(ch.bubbleType, 'sleep');
  run(os, 30);
  assert.equal(ch.state, CharacterState.TYPE, 'seated');
  assert.equal(ch.seatId, 'a');
  assert.equal(ch.bubbleType, 'sleep', 'the Zz stays');

  os.showWaitingBubble(1); // nothing of a sleeping agent's old process replaces it
  assert.equal(ch.bubbleType, 'sleep');

  os.setAgentAsleep(1, false);
  assert.equal(ch.bubbleType, null);
  assert.equal(ch.asleep, false);
});

test('the monitor writes its numbers as number words, units apart', () => {
  assert.equal(formatBytes(512 * 1024 * 1024), '512 MB');
  assert.equal(formatBytes(1.5 * 1024 ** 3), '1.5 GB');
  assert.equal(formatTokens(950), '950');
  assert.equal(formatTokens(12_345), '12.3 k');
  assert.equal(formatTokens(4_560_000), '4.56 M');
  assert.equal(formatShare(0.456), '46%');
  assert.equal(formatUptime(20_000), '<1m');
  assert.equal(formatUptime(3 * 3_600_000 + 12 * 60_000), '3h 12m');
  assert.equal(formatUptime(52 * 3_600_000), '2d 4h');
});

test('the monitor lists the biggest user first', () => {
  const agent = (id: number, tokens: number, memoryBytes?: number, live = true) => ({
    id,
    name: `a${id}`,
    state: 'idle' as const,
    live,
    managed: true,
    memoryBytes,
    tokens: { input: tokens, output: 0, cacheRead: 0, cacheCreation: 0 },
  });
  const agents = [agent(1, 10, 500), agent(2, 300), agent(3, 300, 100, false)];
  assert.deepEqual(
    sortAgents(agents, 'tokens').map((a) => a.id),
    [2, 3, 1], // a tie: the live one first
  );
  assert.deepEqual(
    sortAgents(agents, 'memory').map((a) => a.id),
    [1, 3, 2], // unknown memory last
  );
});
