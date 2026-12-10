/**
 * Characters and their Directories in the office: a launch is checked before it is sent (one
 * character, one session; an attached character only in its Directory), a copy for a
 * Directory is attached there, the Directory modal's characters change the saved cast at
 * once, and the office says who wears which character.
 *
 * Run with: npm test
 */

import { describe, expect, it } from 'vitest';

import type { CharacterProfile } from '../../core/src/characterProfiles.js';
import { CastStore } from '../src/characters/cast.js';
import { checkLaunch, directoryLabel, duplicateFor } from '../src/characters/launchCheck.js';
import { OfficeState } from '../src/office/engine/officeState.js';

const cast = (...dirs: (string | undefined)[]): CharacterProfile[] =>
  dirs.map((directory, i) => ({
    id: `c${i}`,
    name: `C${i}`,
    body: 'flat',
    v: 35,
    ...(directory ? { directory } : {}),
  }));

const here = { name: 'Here', path: '/here' };

describe('checking a launch', () => {
  const profiles = cast('/here', undefined, '/there');

  it("goes ahead while the Directory's own or a global character is free", () => {
    expect(checkLaunch(profiles, 3, new Map(), here)).toEqual({ kind: 'ok' });
    expect(checkLaunch(profiles, 3, new Map([[0, 7]]), here)).toEqual({ kind: 'ok' });
  });

  it('opens the agent of a picked character at work', () => {
    expect(checkLaunch(profiles, 3, new Map([[1, 7]]), here, 1)).toEqual({
      kind: 'busy',
      agentId: 7,
    });
  });

  it('is blocked with everyone at work, or for another Directory’s character', () => {
    const blocked = checkLaunch(
      profiles,
      3,
      new Map([
        [0, 7],
        [1, 8],
      ]),
      here,
    );
    expect(blocked).toEqual({
      kind: 'blocked',
      refusal: { ok: false, reason: 'everyoneAtWork', atWork: [0, 1] },
    });
    expect(checkLaunch(profiles, 3, new Map(), here, 2)).toMatchObject({
      kind: 'blocked',
      refusal: { reason: 'elsewhere', palette: 2 },
    });
  });

  it('copies a character for a Directory: attached there, no id of its own yet', () => {
    const copy = duplicateFor({ ...profiles[1], roles: ['qa'] }, '/here');
    expect(copy).toMatchObject({ name: 'C1 2', directory: '/here', roles: ['qa'] });
    expect(copy).not.toHaveProperty('id');
    expect(duplicateFor(undefined, '/here').directory).toBe('/here');
  });

  it('names a Directory by its Directory', () => {
    expect(directoryLabel(profiles[0], [{ name: 'Here', path: '/here/' }])).toBe('Here');
    expect(directoryLabel(profiles[1], [])).toBe('Global');
    expect(directoryLabel(profiles[2], [])).toBe('/there');
  });
});

describe('changing the saved cast at once', () => {
  it('saves and sends it, a clean draft following along', () => {
    const saves: CharacterProfile[][] = [];
    const store = new CastStore({ save: (p) => saves.push(p) });
    store.receiveProfiles(cast(undefined, undefined));
    store.select(0); // opens a clean draft
    expect(store.changeSaved((p) => (p.id === 'c1' ? { ...p, directory: '/here' } : p))).toBe(true);
    expect(store.getState().profiles[1].directory).toBe('/here');
    expect(store.getState().draft?.[1].directory).toBe('/here');
    expect(store.getState().dirty).toBe(false);
    expect(saves).toHaveLength(1);
    expect(store.changeSaved((p) => p)).toBe(false);
    expect(saves).toHaveLength(1);
  });
});

describe('who wears which character', () => {
  it('lists the top-level agents only, and tells listeners when it changes', () => {
    const office = new OfficeState();
    let told = 0;
    office.subscribeAgents(() => told++);
    office.addAgent(1, 2, 0, undefined, true);
    office.addAgent(2, 3, 0, undefined, true);
    office.addSubagent(1, 'tool-1');
    expect([...office.wornCharacters()]).toEqual([
      [2, 1],
      [3, 2],
    ]);
    office.removeAgent(2);
    expect([...office.wornCharacters()]).toEqual([[2, 1]]);
    expect(told).toBeGreaterThanOrEqual(3);
  });
});
