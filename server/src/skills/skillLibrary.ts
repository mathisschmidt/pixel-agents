/**
 * The skill library (~/.pixel-agents/skills/<id>/SKILL.md) and which characters have which
 * skills (~/.pixel-agents/character-skills.json), shared by every office on the host. The ONE
 * owner of both: every change writes, then broadcasts the whole `skillsLoaded`.
 *
 * A skill's folder is an Agent Skill as Claude Code reads it, so a hand-made one (with
 * scripts or references beside SKILL.md) can be dropped into the library, and ours can be
 * copied out. An agent gets its character's skills when it starts or wakes: they are
 * gathered into a bundle (skillBundleFor) that the provider loads for that session.
 */

import * as fs from 'fs';
import * as path from 'path';

import type { CharacterProfile, Skill, SkillsLoaded } from '../../../core/src/messages.js';
import {
  isCharacterId,
  isSkillId,
  MAX_SKILLS,
  MAX_SKILLS_PER_CHARACTER,
  parseCharacterSkills,
  parseSkillMarkdown,
  skillFrom,
  skillMarkdown,
} from '../../../core/src/skills.js';
import { getCharacterProfiles } from '../characterProfilesStore.js';
import {
  CHARACTER_SKILLS_FILE_NAME,
  SKILL_BUNDLE_PLUGIN_NAME,
  SKILL_BUNDLES_DIR_NAME,
  SKILLS_DIR_NAME,
} from '../constants.js';
import { dataDir } from '../dataDir.js';
import { writeJsonAtomic } from '../jsonFileWatcher.js';

type Broadcast = (message: Record<string, unknown>) => void;

const SKILL_FILE = 'SKILL.md';

const home = () => dataDir();
export const skillsDir = () => path.join(home(), SKILLS_DIR_NAME);
const assignmentsFile = () => path.join(home(), CHARACTER_SKILLS_FILE_NAME);

/** Every skill of the library, by name. A folder without a readable SKILL.md is skipped. */
export function listSkills(): Skill[] {
  let names: string[];
  try {
    names = fs.readdirSync(skillsDir());
  } catch {
    return [];
  }
  const skills: Skill[] = [];
  for (const name of names.sort()) {
    if (!isSkillId(name) || skills.length >= MAX_SKILLS) continue;
    try {
      const skill = parseSkillMarkdown(
        name,
        fs.readFileSync(path.join(skillsDir(), name, SKILL_FILE), 'utf-8'),
      );
      if (skill) skills.push(skill);
    } catch {
      // Not a skill folder.
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

/** The assignments as written (a skill being renamed is still under its old id). */
function readAssignments(known?: ReadonlySet<string>): Record<string, string[]> {
  try {
    return parseCharacterSkills(JSON.parse(fs.readFileSync(assignmentsFile(), 'utf-8')), known);
  } catch {
    return {};
  }
}

/** Which characters have which skills (only skills the library has). */
export function characterSkills(known = new Set(listSkills().map((s) => s.id))) {
  return readAssignments(known);
}

export function skillsLoadedMessage(): SkillsLoaded {
  const skills = listSkills();
  return {
    type: 'skillsLoaded',
    skills,
    characterSkills: characterSkills(new Set(skills.map((s) => s.id))),
  };
}

function writeAssignments(assignments: Record<string, string[]>): void {
  writeJsonAtomic(assignmentsFile(), assignments);
}

/** Write a file through a temporary one, so a reader never sees half of it. */
function writeFileAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf-8');
  fs.renameSync(tmp, file);
}

/**
 * Add a skill, or edit `previousId`. A new name moves its folder (with anything else in it)
 * and the characters that had it keep it. The skill as saved, or null when refused: no name
 * or description, a name taken by another skill, a full library, or a failed write.
 */
export function saveSkill(input: unknown, previousId?: string): Skill | null {
  const skill = skillFrom(input);
  if (!skill) return null;
  const previous = previousId !== undefined && isSkillId(previousId) ? previousId : undefined;
  const target = path.join(skillsDir(), skill.id);
  const existing = listSkills();
  if (skill.id !== previous && existing.some((s) => s.id === skill.id)) return null;
  if (!previous && existing.length >= MAX_SKILLS) return null;
  try {
    const old = previous ? path.join(skillsDir(), previous) : undefined;
    const assignments = readAssignments();
    if (old && previous !== skill.id && fs.existsSync(old)) fs.renameSync(old, target);
    writeFileAtomic(path.join(target, SKILL_FILE), skillMarkdown(skill));
    if (previous && previous !== skill.id) {
      for (const [character, skills] of Object.entries(assignments)) {
        assignments[character] = skills.map((s) => (s === previous ? skill.id : s));
      }
      writeAssignments(assignments);
    }
  } catch (err) {
    console.error('[Pixel Agents] Failed to save a skill:', err);
    return null;
  }
  return skill;
}

/** Delete a skill (its whole folder) and take it off every character. */
export function removeSkill(id: string): boolean {
  if (!isSkillId(id)) return false;
  try {
    fs.rmSync(path.join(skillsDir(), id), { recursive: true, force: true });
    const assignments = readAssignments();
    for (const character of Object.keys(assignments)) {
      assignments[character] = assignments[character].filter((s) => s !== id);
      if (assignments[character].length === 0) delete assignments[character];
    }
    writeAssignments(assignments);
    return true;
  } catch (err) {
    console.error('[Pixel Agents] Failed to remove a skill:', err);
    return false;
  }
}

/** Set a character's skills (library skills only, at most MAX_SKILLS_PER_CHARACTER). */
export function setCharacterSkills(characterId: string, skills: unknown): boolean {
  if (!isCharacterId(characterId) || !Array.isArray(skills)) return false;
  const known = new Set(listSkills().map((s) => s.id));
  const assignments = characterSkills(known);
  const kept = [...new Set(skills.filter((s): s is string => known.has(s as string)))].slice(
    0,
    MAX_SKILLS_PER_CHARACTER,
  );
  if (kept.length > 0) assignments[characterId] = kept;
  else delete assignments[characterId];
  try {
    writeAssignments(assignments);
    return true;
  } catch (err) {
    console.error('[Pixel Agents] Failed to save character skills:', err);
    return false;
  }
}

/** The office's skill messages. Every one is answered with the library as it now is. */
export function handleSkillClientMessage(
  msg: Record<string, unknown>,
  broadcast: Broadcast,
): boolean {
  switch (msg.type) {
    case 'saveSkill':
      saveSkill(msg.skill, typeof msg.previousId === 'string' ? msg.previousId : undefined);
      break;
    case 'removeSkill':
      if (typeof msg.id === 'string') removeSkill(msg.id);
      break;
    case 'setCharacterSkills':
      if (typeof msg.characterId === 'string') setCharacterSkills(msg.characterId, msg.skills);
      break;
    default:
      return false;
  }
  broadcast({ ...skillsLoadedMessage() });
  return true;
}

/** The character an agent wearing `palette` is (external char_N.png sheets have none). */
function characterOf(palette: number | undefined): CharacterProfile | undefined {
  return palette === undefined ? undefined : getCharacterProfiles()[palette];
}

/**
 * Gather the skills of the character `palette` is into its bundle, for one agent's session:
 * ~/.pixel-agents/skill-bundles/<character id>/pixel-agents/skills/<skill>/ (each a copy of
 * the library folder, so a skill's scripts come along). Returns the bundle's folder, or
 * undefined when the character has no skills (or none can be gathered).
 */
export function skillBundleFor(palette: number | undefined): string | undefined {
  const character = characterOf(palette);
  if (!character || !isCharacterId(character.id)) return undefined;
  const skills = characterSkills()[character.id] ?? [];
  const bundle = path.join(home(), SKILL_BUNDLES_DIR_NAME, character.id, SKILL_BUNDLE_PLUGIN_NAME);
  try {
    fs.rmSync(bundle, { recursive: true, force: true });
    if (skills.length === 0) return undefined;
    for (const id of skills) {
      fs.cpSync(path.join(skillsDir(), id), path.join(bundle, 'skills', id), { recursive: true });
    }
    // Copilot loads a plugin folder only with a manifest; Claude Code reads the same one.
    fs.mkdirSync(path.join(bundle, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(
      path.join(bundle, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: SKILL_BUNDLE_PLUGIN_NAME, version: '1.0.0' }),
    );
    return bundle;
  } catch (err) {
    console.error(`[Pixel Agents] Could not gather the skills of ${character.name}:`, err);
    return undefined;
  }
}

/** The names of the skills an agent wearing `palette` gets (for logs and the monitor). */
export function skillNamesFor(palette: number | undefined): string[] {
  const character = characterOf(palette);
  if (!character || !isCharacterId(character.id)) return [];
  const ids = characterSkills()[character.id] ?? [];
  const names = new Map(listSkills().map((s) => [s.id, s.name]));
  return ids.map((id) => names.get(id) ?? id);
}
