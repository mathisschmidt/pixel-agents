/**
 * The skill library's rules (pure): what a skill is, its id, its SKILL.md text, and which
 * characters have which skills.
 *
 * A skill is an Agent Skill in the open format Claude Code reads: a folder named after it
 * holding SKILL.md, front matter (`name`, `description`) then the instructions. The library
 * lives in ~/.pixel-agents/skills/ (server); a character's skills are given to its agents
 * when they start or wake. The display name rides as the instructions' first heading,
 * since the front matter's `name` must be the folder's name.
 */

import { isRecord } from './isRecord.js';
import type { Skill } from './messages.js';

/** Upper bounds, so a hand-edited or hostile library can't grow without limit. */
export const MAX_SKILLS = 200;
/** A skill's id is its folder name and its `name` in SKILL.md: Claude Code's limit. */
export const MAX_SKILL_ID_LENGTH = 64;
export const MAX_SKILL_NAME_LENGTH = 80;
/** Claude Code's limit on a skill's description. */
export const MAX_SKILL_DESCRIPTION_LENGTH = 1024;
export const MAX_SKILL_INSTRUCTIONS_LENGTH = 50_000;
/** The most skills one character may have. */
export const MAX_SKILLS_PER_CHARACTER = 20;

const SKILL_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CHARACTER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const isSkillId = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_SKILL_ID_LENGTH && SKILL_ID_RE.test(value);

export const isCharacterId = (value: unknown): value is string =>
  typeof value === 'string' && CHARACTER_ID_RE.test(value);

/** A skill's id from its name: lower case, accents dropped, words joined by dashes.
 *  Null when nothing is left ("!!!"). */
export function skillId(name: string): string | null {
  const id = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SKILL_ID_LENGTH)
    .replace(/-+$/g, '');
  return id ? id : null;
}

const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' ? value.trim().slice(0, max) : undefined;

/** A skill from a loose value (an office's form, a parsed file), its id from its name.
 *  Null without a usable name or description. */
export function skillFrom(input: unknown): Skill | null {
  if (!isRecord(input)) return null;
  const name = text(input.name, MAX_SKILL_NAME_LENGTH);
  const description = text(input.description, MAX_SKILL_DESCRIPTION_LENGTH);
  const id = name ? skillId(name) : null;
  if (!name || !id || !description) return null;
  return {
    id,
    name,
    description: description.replace(/\s+/g, ' '),
    instructions: (text(input.instructions, MAX_SKILL_INSTRUCTIONS_LENGTH) ?? '').replace(
      /\r\n?/g,
      '\n',
    ),
  };
}

/** SKILL.md for a skill: what Claude Code loads. */
export function skillMarkdown(skill: Skill): string {
  // JSON strings are YAML double-quoted strings: no quoting rule can be missed.
  const lines = [
    '---',
    `name: ${skill.id}`,
    `description: ${JSON.stringify(skill.description)}`,
    '---',
    '',
    `# ${skill.name.replace(/\s+/g, ' ')}`,
  ];
  if (skill.instructions.trim()) lines.push('', skill.instructions.trim());
  return lines.join('\n') + '\n';
}

/** A front matter value: quoted (JSON / YAML double quotes, or single quotes), a folded or
 *  literal block, or plain. */
function frontMatterValue(first: string, rest: string[]): string {
  const value = first.trim();
  if (value === '>' || value === '>-' || value === '|' || value === '|-') {
    return rest.map((l) => l.trim()).join(value.startsWith('>') ? ' ' : '\n');
  }
  if (value.startsWith('"')) {
    try {
      return String(JSON.parse(value));
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
  return [value, ...rest.map((l) => l.trim())].join(' ');
}

/** A skill from its folder name and SKILL.md text (ours, or one written by hand), or
 *  null when it has no description. The name is the instructions' first heading, else
 *  the front matter's, else the id. */
export function parseSkillMarkdown(id: string, markdown: string): Skill | null {
  if (!isSkillId(id)) return null;
  const textIn = markdown.replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(textIn);
  if (!match) return null;
  const fields: Record<string, string> = {};
  const lines = match[1].split('\n');
  for (let i = 0; i < lines.length; i++) {
    const field = /^([A-Za-z][\w-]*):(.*)$/.exec(lines[i]);
    if (!field) continue;
    const rest: string[] = [];
    while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) rest.push(lines[++i]);
    fields[field[1]] = frontMatterValue(field[2], rest);
  }
  let body = match[2].trim();
  let name = fields.name?.trim() || id;
  const heading = /^# (.+)\n?/.exec(body);
  if (heading) {
    name = heading[1].trim();
    body = body.slice(heading[0].length).trim();
  }
  const description = text(fields.description, MAX_SKILL_DESCRIPTION_LENGTH);
  if (!description) return null;
  return {
    id,
    name: name.slice(0, MAX_SKILL_NAME_LENGTH),
    description: description.replace(/\s+/g, ' '),
    instructions: body.slice(0, MAX_SKILL_INSTRUCTIONS_LENGTH),
  };
}

/** Which characters have which skills, from a loose value: unknown character ids and
 *  skill ids that aren't ids are dropped, duplicates too; `known` (the library's ids),
 *  when given, keeps only skills that exist. */
export function parseCharacterSkills(
  value: unknown,
  known?: ReadonlySet<string>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!isRecord(value)) return out;
  for (const [characterId, skills] of Object.entries(value)) {
    if (!isCharacterId(characterId) || !Array.isArray(skills)) continue;
    const kept = [...new Set(skills.filter(isSkillId))].filter((s) => !known || known.has(s));
    if (kept.length > 0) out[characterId] = kept.slice(0, MAX_SKILLS_PER_CHARACTER);
  }
  return out;
}
