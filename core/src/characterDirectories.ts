/**
 * Which Directory a character works in, and who may be launched where.
 *
 * A character is either GLOBAL (no `directory`: usable in every Directory) or attached to one
 * Directory (its `directory` is that Directory's path), and then it is offered and launched
 * only there. One character runs at most one session at a time: a launch the office makes
 * wears a character no agent in the office wears, never a second copy in other clothes. When
 * none is free, the launch is refused and the user decides (create a character, duplicate
 * one, or close a session).
 *
 * Pure (no DOM, no Node): the server applies these rules to every launch it makes, the
 * webview to what it offers. Paths are compared through a key the caller gives (the server:
 * resolved, case-folded on Windows); the default only drops trailing separators.
 */

import type { CharacterProfile } from './characterProfiles.js';
import type { DirectoryCharacterOrder } from './messages.js';
import { rosterPick } from './paletteUtils.js';
import { normalizeRole, type Roles, rolesTake } from './tasks.js';

/** How two paths are compared: equal keys are one Directory. */
export type PathKey = (path: string) => string;

/** Trailing separators dropped (a root stays as it is). */
export const defaultPathKey: PathKey = (p) => p.replace(/[\\/]+$/, '') || p;

/** The Directory `profile` belongs to (a Directory's path), or undefined when it is global. */
export function directoryOf(profile: CharacterProfile | undefined): string | undefined {
  const dir = profile?.directory?.trim();
  return dir ? dir : undefined;
}

/** Whether the character is offered in the Directory at `directoryPath`: it is global, or
 *  attached there. With no Directory (a launch anywhere else), only global characters are. */
export function offeredIn(
  profile: CharacterProfile | undefined,
  directoryPath: string | undefined,
  key: PathKey = defaultPathKey,
): boolean {
  const home = directoryOf(profile);
  if (home === undefined) return true;
  return directoryPath !== undefined && key(home) === key(directoryPath);
}

/** The characters attached to the Directory at `directoryPath`, as palettes in the cast's order. */
export function charactersOfDirectory(
  profiles: readonly CharacterProfile[],
  directoryPath: string,
  key: PathKey = defaultPathKey,
): number[] {
  const wanted = key(directoryPath);
  const out: number[] = [];
  profiles.forEach((p, i) => {
    const home = directoryOf(p);
    if (home !== undefined && key(home) === wanted) out.push(i);
  });
  return out;
}

/** The characters a launch or resume into the Directory at `directoryPath` can be given: offered
 *  there (global, or attached to it) and worn by no agent, as palettes in the cast's order. */
export function freeCharactersFor(
  profiles: readonly CharacterProfile[],
  paletteCount: number,
  worn: ReadonlySet<number>,
  directoryPath: string,
  key: PathKey = defaultPathKey,
): number[] {
  const out: number[] = [];
  for (let p = 0; p < paletteCount; p++) {
    if ((!worn.has(p) || profiles[p]?.multiSession) && offeredIn(profiles[p], directoryPath, key))
      out.push(p);
  }
  return out;
}

/** Every character attached to some Directory (palettes). */
export function attachedCharacters(profiles: readonly CharacterProfile[]): Set<number> {
  const out = new Set<number>();
  profiles.forEach((p, i) => {
    if (directoryOf(p) !== undefined) out.add(i);
  });
  return out;
}

/** Why a launch was refused. */
export type LaunchRefusal =
  /** The picked character already runs a session. */
  | 'busy'
  /** The picked character belongs to another Directory. */
  | 'elsewhere'
  /** Every character offered here is at work. */
  | 'everyoneAtWork'
  /** No character is offered here at all (every one belongs to another Directory). */
  | 'noCharacters';

export type LaunchCharacter =
  | { ok: true; palette: number }
  | {
      ok: false;
      reason: LaunchRefusal;
      /** The character the refusal is about (busy, elsewhere). */
      palette?: number;
      /** The characters offered here, all at work (everyoneAtWork). */
      atWork?: number[];
    };

export interface LaunchCharacterRequest {
  profiles: readonly CharacterProfile[];
  /** The profiles, then any external char_N.png sprites (always global). */
  paletteCount: number;
  /** The characters agents in the office wear (their sessions). */
  worn: ReadonlySet<number>;
  /** Where the agent is launched (a Directory's path, or any other folder). */
  directoryPath?: string;
  /** A character picked from the roster or a Directory's mug shots. */
  picked?: unknown;
  /** The Directory's pick order among its own characters. */
  order?: DirectoryCharacterOrder;
  key?: PathKey;
  random?: () => number;
}

/**
 * The character a launch the office makes wears, or why there is none:
 * - a pick: worn when it is free and offered here;
 * - else one of the Directory's own characters no agent wears (the first in the cast's order,
 *   or a random one for `random`), else a free global character, at random;
 * - else nothing: every character offered here is at work.
 */
export function chooseLaunchCharacter(request: LaunchCharacterRequest): LaunchCharacter {
  const { profiles, paletteCount, worn, directoryPath, key = defaultPathKey } = request;
  const random = request.random ?? Math.random;
  // A multi-session character is never busy: its next session wears its next repeat.
  const isWorn = (p: number) => worn.has(p) && !profiles[p]?.multiSession;
  const picked = rosterPick(request.picked, paletteCount);
  if (picked !== undefined) {
    if (!offeredIn(profiles[picked], directoryPath, key)) {
      return { ok: false, reason: 'elsewhere', palette: picked };
    }
    if (isWorn(picked)) return { ok: false, reason: 'busy', palette: picked };
    return { ok: true, palette: picked };
  }
  const own =
    directoryPath === undefined ? [] : charactersOfDirectory(profiles, directoryPath, key);
  const ownFree = own.filter((p) => !isWorn(p));
  if (ownFree.length > 0) {
    const palette =
      request.order === 'random' ? ownFree[Math.floor(random() * ownFree.length)] : ownFree[0];
    return { ok: true, palette };
  }
  const global: number[] = [];
  for (let p = 0; p < paletteCount; p++) {
    if (directoryOf(profiles[p]) === undefined) global.push(p);
  }
  const globalFree = global.filter((p) => !isWorn(p));
  if (globalFree.length > 0) {
    return { ok: true, palette: globalFree[Math.floor(random() * globalFree.length)] };
  }
  const offered = [...own, ...global];
  if (offered.length === 0) return { ok: false, reason: 'noCharacters' };
  return { ok: false, reason: 'everyoneAtWork', atWork: offered };
}

/** A character's display name for a sentence: its name, else `char_<palette>`. */
export function characterName(profiles: readonly CharacterProfile[], palette: number): string {
  return profiles[palette]?.name?.trim() || `char_${palette}`;
}

/** The sentence an office shows for a refused launch. `directoryName` names the Directory
 *  launched into; `home` the picked character's own Directory, for `elsewhere`. */
export function launchRefusalText(
  refusal: Extract<LaunchCharacter, { ok: false }>,
  profiles: readonly CharacterProfile[],
  names: { directory?: string; home?: string } = {},
): string {
  const where = names.directory ? ` of ${names.directory}` : '';
  switch (refusal.reason) {
    case 'busy':
      return `${characterName(profiles, refusal.palette ?? -1)} is already at work: one character runs one session at a time.`;
    case 'elsewhere':
      return `${characterName(profiles, refusal.palette ?? -1)} belongs to ${names.home ?? 'another Directory'}.`;
    case 'everyoneAtWork':
      return `Every character${where} is at work. Duplicate one in the Characters view for another hand.`;
    case 'noCharacters':
      return `No character can work${names.directory ? ` in ${names.directory}` : ' here'}: every one belongs to another Directory.`;
  }
}

/**
 * The characters whose roles take a task needing `needs` (one role, or a ticket's labels:
 * every one of them), as palettes in the cast's order: the board hands the task to one of
 * them that is free, waking or launching it when it has no session. A task needing nothing
 * (no role, no label) is any character's with a role: every one of them, with `anyRole`;
 * none without it.
 */
export function charactersForRole(
  profiles: readonly CharacterProfile[],
  needs: Roles,
  { anyRole = false }: { anyRole?: boolean } = {},
): number[] {
  const list = (typeof needs === 'string' ? [needs] : (needs ?? [])).filter((n) =>
    normalizeRole(n),
  );
  if (list.length === 0 && !anyRole) return [];
  const out: number[] = [];
  profiles.forEach((p, i) => {
    if (rolesTake(p.roles, list)) out.push(i);
  });
  return out;
}
