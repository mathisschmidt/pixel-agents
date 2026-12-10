/**
 * What a launch from the office would wear, asked before it is sent: one character runs one
 * session at a time, and a character attached to a Directory works only there (core
 * characterDirectories.ts, the rule the server applies too). So a launch the server would refuse
 * is answered here instead: a busy character's agent is opened, and a Directory whose
 * characters are all at work says so and offers to duplicate one.
 */

import { createContext, useContext, useSyncExternalStore } from 'react';

import {
  chooseLaunchCharacter,
  directoryOf,
  type LaunchCharacter,
} from '../../../core/src/characterDirectories.js';
import type { CharacterProfile } from '../../../core/src/characterProfiles.js';
import type { DirectoryCharacterOrder } from '../../../core/src/messages.js';
import type { OfficeState } from '../office/engine/officeState.js';
import { newProfile } from './profiles.js';

export interface LaunchTarget {
  name: string;
  path: string;
  characterOrder?: DirectoryCharacterOrder;
}

export type LaunchCheck =
  | { kind: 'ok' }
  /** The picked character already runs a session: its agent. */
  | { kind: 'busy'; agentId: number }
  /** Nobody free to wear (or the pick belongs elsewhere). */
  | { kind: 'blocked'; refusal: Extract<LaunchCharacter, { ok: false }> };

/** Whether launching into `directory` (as `palette`, when picked) would find a character. */
export function checkLaunch(
  profiles: readonly CharacterProfile[],
  paletteCount: number,
  worn: ReadonlyMap<number, number>,
  directory: LaunchTarget,
  palette?: number,
): LaunchCheck {
  const choice = chooseLaunchCharacter({
    profiles,
    paletteCount,
    worn: new Set(worn.keys()),
    directoryPath: directory.path,
    picked: palette,
    order: directory.characterOrder,
  });
  if (choice.ok) return { kind: 'ok' };
  if (choice.reason === 'busy' && choice.palette !== undefined) {
    const agentId = worn.get(choice.palette);
    if (agentId !== undefined) return { kind: 'busy', agentId };
  }
  return { kind: 'blocked', refusal: choice };
}

/** A copy of `profile` for the Directory at `directoryPath`: its look, roles and name (marked as a
 *  copy), attached there. The cast gives it an id of its own. */
export function duplicateFor(
  profile: CharacterProfile | undefined,
  directoryPath: string,
): CharacterProfile {
  const copy: CharacterProfile = profile ? structuredClone(profile) : newProfile();
  delete copy.id;
  copy.directory = directoryPath;
  if (copy.name) copy.name = `${copy.name} 2`;
  return copy;
}

/** The Directory a character belongs to, by the name of its Directory when one is listed. */
export function directoryLabel(
  profile: CharacterProfile | undefined,
  directories: readonly { name: string; path: string }[],
): string {
  const home = directoryOf(profile);
  if (home === undefined) return 'Global';
  const key = (p: string) => p.replace(/[\\/]+$/, '');
  return directories.find((d) => key(d.path) === key(home))?.name ?? home;
}

/** The characters agents in the office wear, each with its agent, kept current for React. */
export function useWornCharacters(officeState: OfficeState): ReadonlyMap<number, number> {
  const version = useSyncExternalStore(
    (onChange) => officeState.subscribeAgents(onChange),
    () => officeState.getAgentsVersion(),
  );
  return wornSnapshot(officeState, version);
}

let cached: { office: OfficeState; version: number; worn: Map<number, number> } | null = null;
/** One map per version, so React sees the same value until something changed. */
function wornSnapshot(office: OfficeState, version: number): Map<number, number> {
  if (cached?.office !== office || cached.version !== version) {
    cached = { office, version, worn: office.wornCharacters() };
  }
  return cached.worn;
}

/** The office's characters at work, for the roster and the launch drawer (App provides it). */
export interface OfficeCast {
  /** Character (palette) → the agent wearing it. */
  worn: ReadonlyMap<number, number>;
  /** Open an agent, as its card would (its terminal; a sleeping one wakes). */
  openAgent: (agentId: number) => void;
  /** The Directories a character can be attached to (the launch drawer's). */
  directories: readonly LaunchTarget[];
  /** Agents whose session the office can start over (standalone: a terminal of its own,
   *  awake or asleep). */
  resettable: ReadonlySet<number>;
}

export const OfficeCastContext = createContext<OfficeCast>({
  worn: new Map(),
  openAgent: () => {},
  directories: [],
  resettable: new Set(),
});

export const useOfficeCast = (): OfficeCast => useContext(OfficeCastContext);
