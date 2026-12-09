/**
 * The character whose terminal is open waits for the user: it stops, faces them, and stays
 * in its chair if it sits. A prompt sent to it sends it running to its desk, typing there
 * until its agent's status takes over. And a task board's room: the Area under it, with
 * the role its board puts tasks up for.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { beforeAll, test } from 'vitest';

import { AREA_DEFAULT_COLORS } from '../src/constants.js';
import { areaAt, updateAreaRole } from '../src/office/editor/editorActions.js';
import { OfficeState } from '../src/office/engine/officeState.js';
import type { LoadedAssetData } from '../src/office/layout/furnitureCatalog.js';
import { buildDynamicCatalog } from '../src/office/layout/furnitureCatalog.js';
import type { OfficeLayout } from '../src/office/types.js';
import { CharacterState, Direction, TileType } from '../src/office/types.js';
import { submitsPrompt } from '../src/terminal/promptSubmit.js';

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

const LAB_COLOR = AREA_DEFAULT_COLORS[0];

function layout(): OfficeLayout {
  const cols = 12;
  const rows = 8;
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

test('its terminal open, a standing character stops, faces the user and waits', () => {
  const os = new OfficeState(layout());
  os.addAgent(1, undefined, undefined, 'a', true);
  const ch = os.characters.get(1)!;
  os.setAgentActive(1, false);
  run(os, 0.2); // up from its chair
  ch.state = CharacterState.IDLE;
  ch.tileCol = 8;
  ch.tileRow = 5;
  ch.x = 8 * 16 + 8;
  ch.y = 5 * 16 + 8;
  ch.dir = Direction.LEFT;

  os.setAttendedAgent(1);
  run(os, 30); // long enough to wander many times
  assert.equal(ch.state, CharacterState.IDLE);
  assert.deepEqual([ch.tileCol, ch.tileRow], [8, 5], 'it stayed where it was');
  assert.equal(ch.dir, Direction.DOWN, 'facing the user');
  assert.equal(os.cameraFollowId, 1, 'the camera is on it');

  os.setAttendedAgent(null);
  run(os, 30);
  assert.ok(ch.attended === false);
});

test('a prompt sends it running to its desk, where it types until its status comes', () => {
  const os = new OfficeState(layout());
  os.addAgent(1, undefined, undefined, 'a', true);
  const ch = os.characters.get(1)!;
  os.setAgentActive(1, false);
  run(os, 0.2);
  Object.assign(ch, { state: CharacterState.IDLE, tileCol: 10, tileRow: 6, x: 168, y: 104 });
  os.setAttendedAgent(1);
  run(os, 1);

  os.rushToSeat(1);
  run(os, 0.3);
  assert.equal(ch.state, CharacterState.WALK);
  assert.equal(ch.running, true, 'it runs');
  run(os, 3);
  assert.equal(ch.state, CharacterState.TYPE, 'at its desk');
  assert.deepEqual([ch.tileCol, ch.tileRow], [1, 1]);
  assert.equal(ch.running, false);
  assert.ok((ch.rushTimer ?? 0) > 0, 'working on the prompt');

  os.setAgentActive(1, true); // the agent's own status takes over
  assert.equal(ch.rushTimer, 0);
});

test('only Enter sends a prompt: not a line break, not a paste', () => {
  assert.equal(submitsPrompt('\r'), true);
  assert.equal(submitsPrompt('fix it\r'), true);
  assert.equal(submitsPrompt('\\\r'), false); // the key bar's line break
  assert.equal(submitsPrompt('\x1b\r'), false); // Alt+Enter
  assert.equal(submitsPrompt('\x1b[200~a\rb\x1b[201~'), false);
  assert.equal(submitsPrompt('abc'), false);
});

test("a room's role, and the room under a board", () => {
  const base: OfficeLayout = {
    ...layout(),
    areas: [{ label: 'Lab', color: LAB_COLOR }],
    areaTiles: new Array<string | null>(12 * 8)
      .fill(null)
      .map((_, i) => (i === 5 * 12 + 3 ? 'Lab' : null)),
  };
  const withRole = updateAreaRole(base, 'Lab', '  Front   end ');
  assert.deepEqual(withRole.areas, [{ label: 'Lab', color: LAB_COLOR, role: 'Front end' }]);
  assert.equal(updateAreaRole(withRole, 'Lab', 'Front end'), withRole, 'no change, same layout');
  assert.deepEqual(updateAreaRole(withRole, 'Lab', '').areas, [{ label: 'Lab', color: LAB_COLOR }]);
  assert.equal(areaAt(withRole, 3, 5)?.role, 'Front end');
  assert.equal(areaAt(withRole, 4, 5), undefined);
  assert.equal(areaAt(withRole, -1, 0), undefined);
});
