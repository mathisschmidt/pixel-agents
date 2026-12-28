import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  charactersForRole,
  chooseLaunchCharacter,
  freeCharactersFor,
  offeredIn,
} from '../../core/src/characterDirectories.js';
import type { CharacterProfile } from '../../core/src/characterProfiles.js';
import { parseCharacterProfiles } from '../../core/src/characterProfiles.js';
import { DEFAULT_CHARACTER_PROFILES } from '../../core/src/defaultCharacterProfiles.js';
import { cleanRoles, nextTaskFor, roleTakes } from '../../core/src/tasks.js';
import {
  charactersMadeGlobalMessage,
  dismissCharactersMadeGlobal,
  migrateDirectoryDefaults,
} from '../src/characterDirectories.js';
import {
  getCharacterProfiles,
  writeCharacterProfiles,
} from '../src/characterProfilesPersistence.js';
import { readConfig, writeConfig } from '../src/configPersistence.js';

const cast = (...dirs: (string | undefined)[]) =>
  dirs.map((directory, i) => ({
    id: `c${i}`,
    body: 'flat',
    v: 35,
    ...(directory ? { directory } : {}),
  }));

describe('several roles', () => {
  it('keeps a character’s roles trimmed, one spelling each', () => {
    expect(cleanRoles([' Frontend ', 'frontend', '', 'Code  review', 3])).toEqual([
      'Frontend',
      'Code review',
    ]);
    expect(cleanRoles('reviewer')).toEqual(['reviewer']);
    expect(cleanRoles(undefined)).toEqual([]);
  });

  it('an agent takes the tasks of any of its roles, and any-role tasks', () => {
    expect(roleTakes(['frontend', 'reviewer'], 'Reviewer')).toBe(true);
    expect(roleTakes(['frontend'], 'reviewer')).toBe(false);
    expect(roleTakes(['frontend'], undefined)).toBe(true);
    expect(roleTakes([], undefined)).toBe(false);
    const tasks = [
      { id: 'a', title: 'A', details: '', state: 'todo', role: 'ops', createdAt: 1, updatedAt: 1 },
      { id: 'b', title: 'B', details: '', state: 'todo', role: 'qa', createdAt: 2, updatedAt: 2 },
    ] as const;
    expect(nextTaskFor([...tasks], ['qa', 'docs'])?.id).toBe('b');
  });

  it('reads a single role stored before roles existed into roles', () => {
    const [p] = parseCharacterProfiles([{ id: 'x', body: 'flat', v: 35, role: ' Reviewer ' }])!;
    expect(p.roles).toEqual(['Reviewer']);
    expect(p).not.toHaveProperty('role');
    const [kept] = parseCharacterProfiles([{ id: 'y', body: 'flat', v: 35, roles: ['a', 'A'] }])!;
    expect(kept.roles).toEqual(['a']);
    const same = { id: 'z', body: 'flat', v: 35, roles: ['qa'], directory: '/p' };
    expect(parseCharacterProfiles([same])![0]).toBe(same);
    expect(parseCharacterProfiles([{ body: 'flat', roles: 'qa' }])).toBeNull();
  });

  it('lists the characters a role has', () => {
    const profiles = [
      { body: 'flat', roles: ['qa'] },
      { body: 'flat' },
      { body: 'flat', roles: ['Ops', 'QA'] },
    ];
    expect(charactersForRole(profiles, 'qa')).toEqual([0, 2]);
    expect(charactersForRole(profiles, '')).toEqual([]);
  });
});

describe('one character, one session', () => {
  const profiles = cast(undefined, '/a', '/b', '/a/', undefined);
  const choose = (worn: number[], directoryPath?: string, picked?: number) =>
    chooseLaunchCharacter({
      profiles,
      paletteCount: profiles.length,
      worn: new Set(worn),
      directoryPath,
      picked,
      random: () => 0,
    });

  it('offers a global character everywhere, an attached one only in its Directory', () => {
    expect(offeredIn(profiles[0], '/b')).toBe(true);
    expect(offeredIn(profiles[1], '/a/')).toBe(true);
    expect(offeredIn(profiles[1], '/b')).toBe(false);
    expect(offeredIn(profiles[1], undefined)).toBe(false);
  });

  it("wears the Directory's own free characters first, in order, then a free global one", () => {
    expect(choose([], '/a')).toEqual({ ok: true, palette: 1 });
    expect(choose([1], '/a')).toEqual({ ok: true, palette: 3 });
    expect(choose([1, 3], '/a')).toEqual({ ok: true, palette: 0 });
    expect(choose([0, 1, 3], '/a')).toEqual({ ok: true, palette: 4 });
    expect(choose([], '/elsewhere')).toEqual({ ok: true, palette: 0 });
  });

  it('never finds a multi-session character busy', () => {
    const profiles: CharacterProfile[] = cast('/a', '/a');
    profiles[1].multiSession = true;
    const run = (picked?: number) =>
      chooseLaunchCharacter({
        profiles,
        paletteCount: 2,
        worn: new Set([0, 1]),
        directoryPath: '/a',
        picked,
      });
    expect(run(1)).toEqual({ ok: true, palette: 1 });
    expect(run(0)).toMatchObject({ ok: false, reason: 'busy' });
    expect(run()).toEqual({ ok: true, palette: 1 });
  });

  it('refuses rather than repeat, and says why', () => {
    expect(choose([0, 1, 3, 4], '/a')).toEqual({
      ok: false,
      reason: 'everyoneAtWork',
      atWork: [1, 3, 0, 4],
    });
    expect(choose([], '/a', 2)).toMatchObject({ ok: false, reason: 'elsewhere', palette: 2 });
    expect(choose([1], '/a', 1)).toMatchObject({ ok: false, reason: 'busy', palette: 1 });
    expect(choose([], '/a', 1)).toEqual({ ok: true, palette: 1 });
    const allAttached = cast('/x', '/y');
    expect(
      chooseLaunchCharacter({
        profiles: allAttached,
        paletteCount: 2,
        worn: new Set(),
        directoryPath: '/z',
      }),
    ).toEqual({ ok: false, reason: 'noCharacters' });
  });

  it('lists who a launch or resume can pick: offered in the Directory and not at work', () => {
    const free = (worn: number[], dir: string, count = profiles.length) =>
      freeCharactersFor(profiles, count, new Set(worn), dir);
    // /a: the globals (0, 4) and its own (1, 3).
    expect(free([], '/a')).toEqual([0, 1, 3, 4]);
    expect(free([1, 4], '/a')).toEqual([0, 3]);
    expect(free([0, 1, 3, 4], '/a')).toEqual([]);
    // Another Directory's characters are never offered; an external sprite is global.
    expect(free([], '/b')).toEqual([0, 2, 4]);
    expect(free([], '/elsewhere', 6)).toEqual([0, 4, 5]);
  });
});

describe('moving Directory defaults onto the characters', () => {
  let home: string;
  const originalHome = process.env.HOME;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-char-dirs-'));
    process.env.HOME = home;
  });
  afterEach(() => {
    process.env.HOME = originalHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('attaches a character one Directory listed, makes one several listed global, and drops the lists', () => {
    expect(writeCharacterProfiles(cast(undefined, undefined, undefined, '/c'))).toBe(true);
    const cfg = readConfig();
    cfg.directories = [
      { name: 'A', path: '/a', characters: [0, 1], characterOrder: 'random' },
      { name: 'B', path: '/b', characters: [1, 2, 3, 9] },
    ];
    writeConfig(cfg);

    expect(migrateDirectoryDefaults()).toBe(true);

    const profiles = getCharacterProfiles();
    expect(profiles.map((p) => p.directory)).toEqual(['/a', undefined, '/b', '/c']);
    const after = readConfig();
    expect(after.directories).toEqual([
      { name: 'A', path: '/a', characterOrder: 'random' },
      { name: 'B', path: '/b' },
    ]);
    expect(after.charactersMadeGlobal).toEqual(['c1']);
    expect(charactersMadeGlobalMessage()).toEqual({
      type: 'charactersMadeGlobal',
      characterIds: ['c1'],
    });
    // nothing left to move: a second start changes nothing
    expect(migrateDirectoryDefaults()).toBe(false);
  });

  it('warns only about characters still global, until dismissed', () => {
    expect(writeCharacterProfiles(cast(undefined, '/a'))).toBe(true);
    const cfg = readConfig();
    cfg.charactersMadeGlobal = ['c0', 'c1', 'gone'];
    writeConfig(cfg);

    expect(charactersMadeGlobalMessage().characterIds).toEqual(['c0']);
    dismissCharactersMadeGlobal();
    expect(readConfig().charactersMadeGlobal).toEqual([]);
    expect(charactersMadeGlobalMessage().characterIds).toEqual([]);
  });

  it('without a characters.json, attaches the default cast and writes it', () => {
    const cfg = readConfig();
    cfg.directories = [{ name: 'A', path: '/a', characters: [2] }];
    writeConfig(cfg);

    expect(migrateDirectoryDefaults()).toBe(true);

    const profiles = getCharacterProfiles();
    expect(profiles).toHaveLength(DEFAULT_CHARACTER_PROFILES.length);
    expect(profiles[2].directory).toBe('/a');
    expect(fs.existsSync(path.join(home, '.pixel-agents', 'characters.json'))).toBe(true);
  });
});
