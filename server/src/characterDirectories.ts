/**
 * Characters and their Directories on the server: the one-time move of the Directories' old
 * "default characters" onto the characters themselves, and the warning it leaves.
 *
 * Before, any Directory could list any character among its defaults, so one character could
 * be several Directories' at once. Now a character is global or attached to ONE Directory (its
 * profile's `directory`, core characterDirectories.ts). The move, run once at startup by both
 * surfaces while config.json still holds such lists:
 * - a character listed by exactly one Directory is attached to it (unless it already has one);
 * - one listed by several stays global, and its id joins `charactersMadeGlobal`, the warning
 *   an office shows (`charactersMadeGlobal`) until someone dismisses it;
 * - the lists are then dropped from config.json, keeping each Directory's pick order.
 * characters.json is written first: if that fails nothing else is, and the next start tries
 * again.
 */

import { directoryOf } from '../../core/src/characterDirectories.js';
import type { CharactersMadeGlobal } from '../../core/src/messages.js';
import { getCharacterProfiles, writeCharacterProfiles } from './characterProfilesPersistence.js';
import { readConfig, withDirectoryCharacters, writeConfig } from './configPersistence.js';

/** Attach each Directory's old default characters (see the file comment). True when it
 *  changed anything. */
export function migrateDirectoryDefaults(): boolean {
  const cfg = readConfig();
  const listed = cfg.directories.filter((d) => (d.characters?.length ?? 0) > 0);
  if (listed.length === 0) return false;
  const profiles = getCharacterProfiles();
  const listedBy = new Map<number, string[]>();
  for (const directory of listed) {
    for (const palette of directory.characters ?? []) {
      if (palette >= profiles.length) continue; // an external char_N.png: no profile to attach
      const paths = listedBy.get(palette) ?? [];
      if (!paths.includes(directory.path)) paths.push(directory.path);
      listedBy.set(palette, paths);
    }
  }
  const madeGlobal: string[] = [];
  let attached = 0;
  const next = profiles.map((profile, palette) => {
    const paths = listedBy.get(palette);
    if (!paths || directoryOf(profile) !== undefined) return profile;
    if (paths.length > 1) {
      if (profile.id) madeGlobal.push(profile.id);
      return profile;
    }
    attached++;
    return { ...profile, directory: paths[0] };
  });
  if (attached > 0 && !writeCharacterProfiles(next)) return false;
  cfg.directories = cfg.directories.map((d) =>
    withDirectoryCharacters({ name: d.name, path: d.path }, { characterOrder: d.characterOrder }),
  );
  cfg.charactersMadeGlobal = [...new Set([...cfg.charactersMadeGlobal, ...madeGlobal])];
  if (!writeConfig(cfg)) return attached > 0;
  console.log(
    `[Pixel Agents] Characters: ${attached} attached to their Directory, ${madeGlobal.length} made global (listed by several)`,
  );
  return true;
}

/** The warning as the office gets it: the characters made global that are still in the cast
 *  and still global (one attached since needs no warning). */
export function charactersMadeGlobalMessage(): CharactersMadeGlobal {
  const ids = new Set(readConfig().charactersMadeGlobal);
  const characterIds = getCharacterProfiles()
    .filter((p) => p.id !== undefined && ids.has(p.id) && directoryOf(p) === undefined)
    .map((p) => p.id!);
  return { type: 'charactersMadeGlobal', characterIds };
}

/** An office dismissed the warning: forget the list. */
export function dismissCharactersMadeGlobal(): void {
  const cfg = readConfig();
  if (cfg.charactersMadeGlobal.length === 0) return;
  cfg.charactersMadeGlobal = [];
  writeConfig(cfg);
}
