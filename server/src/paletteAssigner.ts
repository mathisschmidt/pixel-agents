/**
 * Server-side look assignment.
 *
 * Gives agents their look (palette + repeat, core chooseLook) when they're
 * created, so every connected client draws the same character.
 */

import {
  attachedCharacters,
  chooseLaunchCharacter,
  directoryOf,
  type LaunchCharacter,
  launchRefusalText,
} from '../../core/src/characterDirectories.js';
import type { Directory } from '../../core/src/messages.js';
import { chooseLook, repeatFor } from '../../core/src/paletteUtils.js';
import type { AgentStateStore } from './agentStateStore.js';
import { getCharacterProfiles } from './characterProfilesStore.js';
import { normalizeDirectoryPath } from './directories.js';
import type { AgentState } from './types.js';

/**
 * Palettes are the character profiles (characters.json, owned by
 * characterProfilesStore) followed by any char_N.png sprites from external asset
 * directories, so the count moves when either changes. The external count mirrors the
 * setHookProvider / setTeamSwitch module-level setter pattern in transcriptParser.ts.
 */
let externalCount = 0;

/** Set after external asset directories are scanned for character sprites. */
export function setExternalCharacterCount(count: number): void {
  externalCount = Math.max(0, Math.floor(count));
}

/** Palettes an agent can wear (at least one: the profile list is never empty). */
export function getPaletteCount(): number {
  return getCharacterProfiles().length + externalCount;
}

/** What a launch asks of a new agent's look. */
export interface LaunchLook {
  /** A character picked from the roster (a palette index). */
  picked?: number;
  /** The Directory launched into: its own characters. */
  directory?: Directory;
}

/** The characters agents in the office wear: one session each. Teammates and sub-agents
 *  wear their lead's look and are its session's, so they hold no character of their own. */
export function wornCharacters(store: AgentStateStore, except?: number): Set<number> {
  const worn = new Set<number>();
  for (const agent of store.values()) {
    if (agent.id === except || agent.leadAgentId !== undefined) continue;
    if (agent.palette !== undefined) worn.add(agent.palette);
  }
  return worn;
}

/**
 * The character a launch the office makes wears (core chooseLaunchCharacter: one character,
 * one session; an attached character works only in its Directory), or the refusal with the
 * sentence to show.
 */
export function chooseLaunchLook(
  store: AgentStateStore,
  launch: LaunchLook & { directoryPath?: string },
): { ok: true; palette: number } | { ok: false; reason: string; refusal: LaunchCharacter } {
  const profiles = getCharacterProfiles();
  const choice = chooseLaunchCharacter({
    profiles,
    paletteCount: getPaletteCount(),
    worn: wornCharacters(store),
    directoryPath: launch.directory?.path ?? launch.directoryPath,
    picked: launch.picked,
    order: launch.directory?.characterOrder,
    key: normalizeDirectoryPath,
  });
  if (choice.ok) return choice;
  const home = choice.palette === undefined ? undefined : directoryOf(profiles[choice.palette]);
  const reason = launchRefusalText(choice, profiles, {
    directory: launch.directory?.name,
    home,
  });
  return { ok: false, reason, refusal: choice };
}

/** Put the character `palette` on `agent`: the character as drawn, or (only an agent the
 *  office could not refuse) its next repeat. */
export function wearCharacter(agent: AgentState, store: AgentStateStore, palette: number): void {
  agent.palette = palette;
  agent.repeat = repeatFor(
    palette,
    [...store.values()].filter((existing) => existing.id !== agent.id),
  );
}

/**
 * Give an agent its look whatever the office holds (core chooseLook: the roster pick, else
 * one of the Directory's own characters no one wears, else a random global character; a
 * character already in the office as its next repeat): for agents that can't be refused
 * (adopted, restored, VS Code launches). A no-op for an agent that already has one
 * (restored, or a teammate that copied its lead's).
 */
export function assignPaletteIfNeeded(
  agent: AgentState,
  store: AgentStateStore,
  launch: LaunchLook = {},
): void {
  if (agent.palette !== undefined) return;
  const look = chooseLook({
    paletteCount: getPaletteCount(),
    worn: [...store.values()].filter((existing) => existing.id !== agent.id),
    picked: launch.picked,
    directory: launch.directory,
    reserved: attachedCharacters(getCharacterProfiles()),
  });
  agent.palette = look.palette;
  agent.repeat = look.repeat;
}
