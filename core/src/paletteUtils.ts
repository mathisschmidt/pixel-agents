/**
 * A new agent's look: which character it wears, and which copy of that
 * character it is (so two agents never look the same).
 *
 * Pure functions with no DOM/sprite dependencies — safe for use in both
 * browser (webview) and Node.js (server) environments. How a copy looks (its
 * clothes colour) is the webview's business; here a copy is only a number.
 */

import { pickDirectoryCharacter } from './directoryCharacters.js';
import type { DirectoryCharacterOrder } from './messages.js';

/**
 * An agent's look. `repeat` counts the copies of one character in the
 * office: 0 is the character as drawn, 1 its first repeat, 2 the next…
 */
export interface Look {
  palette: number;
  repeat: number;
}

/** An agent's look as far as picking goes (either part may still be unset). */
export type WornLook = Partial<Look>;

/** The repeat a new agent wearing `palette` gets: the lowest one no agent in
 *  `worn` wearing that character holds (0 when no one wears it). */
export function repeatFor(palette: number, worn: Iterable<WornLook>): number {
  const taken = new Set<number>();
  for (const look of worn) {
    if (look.palette === palette) taken.add(look.repeat ?? 0);
  }
  let repeat = 0;
  while (taken.has(repeat)) repeat++;
  return repeat;
}

/**
 * A character picked at random for an agent the office did not launch (adopted from another
 * terminal, restored without a look) among those with the fewest copies in the office: it
 * never repeats one already in the office while some character is free, and once the whole
 * cast is in, no character gets a third copy until every one has a second (and so on). Such
 * an agent can't be refused, so it may repeat; launches the office makes never do
 * (characterDirectories.ts chooseLaunchCharacter). Characters attached to a Directory
 * (`reserved`) are left out — they work only in their own Directory — unless every
 * character is.
 *
 * @param paletteCount - Total number of available palettes (e.g., 6)
 * @param worn - The looks of the agents already in the office
 * @param random - Source of randomness in [0, 1) (tests pass a fixed one)
 * @param reserved - Palettes not to pick (characters attached to a Directory)
 */
export function pickRandomPalette(
  paletteCount: number,
  worn: readonly WornLook[],
  random: () => number = Math.random,
  reserved: ReadonlySet<number> = new Set(),
): number {
  const all = Array.from({ length: paletteCount }, (_, palette) => palette);
  const open = all.filter((palette) => !reserved.has(palette));
  const allowed = open.length > 0 ? open : all;
  const copies = new Map<number, number>(allowed.map((palette) => [palette, 0]));
  for (const look of worn) {
    const n = look.palette === undefined ? undefined : copies.get(look.palette);
    if (n !== undefined) copies.set(look.palette!, n + 1);
  }
  const fewest = Math.min(...copies.values());
  const pool = allowed.filter((palette) => copies.get(palette) === fewest);
  return pool[Math.floor(random() * pool.length)];
}

export interface LookRequest {
  paletteCount: number;
  /** The looks of the agents already in the office. */
  worn: readonly WornLook[];
  /** A character picked from the roster: worn even when someone else wears it. */
  picked?: number;
  /** The Directory's own characters, those attached to it (pickDirectoryCharacter). */
  directory?: { characters?: readonly number[]; characterOrder?: DirectoryCharacterOrder };
  /** Characters a random pick leaves out: those attached to a Directory (pickRandomPalette). */
  reserved?: ReadonlySet<number>;
  random?: () => number;
}

/** A roster pick as it arrives (`launchAgent.palette`, any value), when it
 *  names a character in the cast: an integer in [0, paletteCount). */
export function rosterPick(raw: unknown, paletteCount: number): number | undefined {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return undefined;
  return raw >= 0 && raw < paletteCount ? raw : undefined;
}

/**
 * A look for an agent that has to get one whatever the office holds (adopted,
 * restored, or launched by a surface that never refuses: VS Code), first match
 * wins: the roster pick, else one of the Directory's own characters no one
 * wears, else a random pick among the global characters. Whichever it is, an
 * agent wearing a character already in the office is its next repeat. Launches
 * the standalone office makes choose with chooseLaunchCharacter instead, which
 * refuses rather than repeat.
 */
export function chooseLook(request: LookRequest): Look {
  const { paletteCount, worn, directory, random = Math.random } = request;
  const wornPalettes = new Set<number>();
  for (const look of worn) if (look.palette !== undefined) wornPalettes.add(look.palette);
  const palette =
    rosterPick(request.picked, paletteCount) ??
    pickDirectoryCharacter(
      directory?.characters ?? [],
      directory?.characterOrder ?? 'priority',
      paletteCount,
      wornPalettes,
      random,
    ) ??
    pickRandomPalette(paletteCount, worn, random, request.reserved);
  return { palette, repeat: repeatFor(palette, worn) };
}
