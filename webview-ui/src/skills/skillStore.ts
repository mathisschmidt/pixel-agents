/**
 * The skill library and which characters have which skills, as the server last sent them
 * (skillsLoaded), outside React like the task board's store. The office never edits them
 * itself: it asks (saveSkill, removeSkill, setCharacterSkills) and redraws from the answer.
 *
 * Also the Skills panel's open state, so any part of the UI (a bookshelf, the Characters
 * view's roster) can open it on a character without threading props through App.
 */

import { useSyncExternalStore } from 'react';

import type { Skill } from '../../../core/src/messages.js';
import { isSkillId, parseCharacterSkills } from '../../../core/src/skills.js';

export interface SkillLibrary {
  skills: readonly Skill[];
  /** Character id → its skill ids. */
  characterSkills: Readonly<Record<string, string[]>>;
}

export interface SkillsPanelState {
  open: boolean;
  /** The character to show first (its permanent id), when opened on one. */
  characterId?: string;
}

let library: SkillLibrary = { skills: [], characterSkills: {} };
let panel: SkillsPanelState = { open: false };
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

const isSkill = (value: unknown): value is Skill => {
  const s = value as Skill;
  return (
    typeof s === 'object' &&
    s !== null &&
    isSkillId(s.id) &&
    typeof s.name === 'string' &&
    typeof s.description === 'string' &&
    typeof s.instructions === 'string'
  );
};

/** Take a skills message (useExtensionMessages). Returns whether it was one. */
export function handleSkillMessage(msg: {
  type?: unknown;
  skills?: unknown;
  characterSkills?: unknown;
}): boolean {
  if (msg.type !== 'skillsLoaded') return false;
  if (Array.isArray(msg.skills)) {
    const skills = msg.skills.filter(isSkill);
    library = {
      skills,
      characterSkills: parseCharacterSkills(msg.characterSkills, new Set(skills.map((s) => s.id))),
    };
    notify();
  }
  return true;
}

export function openSkillsPanel(characterId?: string): void {
  panel = { open: true, characterId };
  notify();
}

export function closeSkillsPanel(): void {
  panel = { open: false };
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSkillLibrary(): SkillLibrary {
  return useSyncExternalStore(subscribe, () => library);
}

export function useSkillsPanel(): SkillsPanelState {
  return useSyncExternalStore(subscribe, () => panel);
}
