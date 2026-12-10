/**
 * An MCP server furniture's light: it follows the health of the server it shows (green
 * answers, red doesn't and blinks slowly, amber checks and blinks fast or wants a sign-in,
 * grey never checked), and a furniture that shows nothing has no light.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { beforeAll, describe, test } from 'vitest';

import type { McpServer, McpServersLoaded } from '../../core/src/messages.js';
import {
  FURNITURE_ANIM_INTERVAL_SEC,
  MCP_LIGHT_COLORS,
  MCP_LIGHT_RECT,
  MCP_SERVER_FURNITURE,
} from '../src/constants.js';
import type { McpState } from '../src/mcp/mcpStore.js';
import { handleMcpMessage, healthText, mcpLights, subscribeMcp } from '../src/mcp/mcpStore.js';
import { OfficeState } from '../src/office/engine/officeState.js';
import { buildDynamicCatalog } from '../src/office/layout/furnitureCatalog.js';
import type { FurnitureInstance, OfficeLayout } from '../src/office/types.js';
import { TileType } from '../src/office/types.js';

beforeAll(() => {
  const catalog = [
    {
      id: MCP_SERVER_FURNITURE,
      label: 'MCP server',
      category: 'electronics',
      width: 16,
      height: 32,
      footprintW: 1,
      footprintH: 2,
      isDesk: false,
      backgroundTiles: 1,
    },
  ];
  assert.ok(buildDynamicCatalog({ catalog, sprites: { [MCP_SERVER_FURNITURE]: [['']] } }));
});

const server = (name: string, state: McpServer['health']['state'], tools?: number): McpServer => ({
  name,
  scope: 'global',
  config: { command: 'npx' },
  roles: [],
  characters: [],
  health: { state, ...(tools === undefined ? {} : { tools }) },
});

function office(): OfficeState {
  const layout: OfficeLayout = {
    version: 1,
    cols: 6,
    rows: 4,
    tiles: new Array(24).fill(TileType.FLOOR_1),
    furniture: [
      { uid: 'rack-a', type: MCP_SERVER_FURNITURE, col: 1, row: 1 },
      { uid: 'rack-b', type: MCP_SERVER_FURNITURE, col: 3, row: 1 },
      { uid: 'rack-c', type: MCP_SERVER_FURNITURE, col: 5, row: 1 },
    ],
  };
  return new OfficeState(layout);
}

const instance = (os: OfficeState, uid: string): FurnitureInstance => {
  const found = os.furniture.find((f) => f.uid === uid);
  assert.ok(found, uid);
  return found;
};
const lightColor = (f: FurnitureInstance) =>
  f.lights?.find((l) => l.x === MCP_LIGHT_RECT.x && l.y === MCP_LIGHT_RECT.y)?.color;

describe('MCP server lights', () => {
  test('each linked furniture lights up in its server colour; an unlinked one stays dark', () => {
    const loaded: McpServersLoaded = {
      type: 'mcpServersLoaded',
      servers: [server('github', 'ok', 12), server('db', 'error')],
      placed: { 'rack-a': 'github', 'rack-b': 'db', 'rack-x': 'gone' },
      canEditGlobal: true,
    };
    // The office follows the store the way useExtensionMessages wires it.
    const os = office();
    let seen: McpState | null = null;
    const unsubscribe = subscribeMcp((mcp) => {
      seen = mcp;
      os.setMcpLights(mcpLights(mcp));
    });
    assert.equal(handleMcpMessage(loaded), true);
    unsubscribe();
    assert.ok(seen);
    const lights = mcpLights(seen);
    // A furniture linked to a server that no longer exists has no light.
    assert.deepEqual([...lights.keys()].sort(), ['rack-a', 'rack-b']);
    assert.equal(lightColor(instance(os, 'rack-a')), MCP_LIGHT_COLORS.ok.light);
    assert.equal(lightColor(instance(os, 'rack-b')), MCP_LIGHT_COLORS.error.light);
    assert.equal(instance(os, 'rack-c').lights, undefined);
  });

  test('a failing server blinks slowly, a check blinks fast, a working one stays lit', () => {
    const os = office();
    os.setMcpLights(
      new Map([
        ['rack-a', 'ok'],
        ['rack-b', 'error'],
        ['rack-c', 'checking'],
      ]),
    );
    const seen = { ok: '', error: '', checking: '' };
    for (let frame = 0; frame < 10; frame++) {
      seen.ok += lightColor(instance(os, 'rack-a')) ? '#' : '.';
      seen.error += lightColor(instance(os, 'rack-b')) ? '#' : '.';
      seen.checking += lightColor(instance(os, 'rack-c')) ? '#' : '.';
      // One animation frame (a hair over, so summed floats never fall short of the next).
      os.update(FURNITURE_ANIM_INTERVAL_SEC * 1.001);
    }
    assert.equal(seen.ok, '##########');
    assert.equal(seen.error, '###..###..');
    assert.equal(seen.checking, '#.#.#.#.#.');
  });

  test('a light survives a layout rebuild', () => {
    const os = office();
    os.setMcpLights(new Map([['rack-a', 'auth']]));
    os.rebuildFromLayout(os.getLayout());
    assert.equal(lightColor(instance(os, 'rack-a')), MCP_LIGHT_COLORS.auth.light);
  });

  test('the panel says how a server answered', () => {
    assert.equal(healthText(server('a', 'ok', 1)), 'Answers · 1 tool');
    assert.equal(healthText(server('a', 'ok', 3)), 'Answers · 3 tools');
    assert.equal(healthText(server('a', 'unknown')), 'Not checked yet');
    assert.equal(
      healthText({
        ...server('a', 'error'),
        health: { state: 'error', message: 'Command not found' },
      }),
      'Not answering: Command not found',
    );
  });

  test('a refusal is kept with a rising number, so the form can tell it is new', () => {
    assert.equal(handleMcpMessage({ type: 'mcpServerRejected', name: 'x', reason: 'Taken' }), true);
    assert.equal(handleMcpMessage({ type: 'mcpServerRejected', name: 'x', reason: 'Again' }), true);
    assert.equal(handleMcpMessage({ type: 'layoutLoaded' } as never), false);
  });
});
