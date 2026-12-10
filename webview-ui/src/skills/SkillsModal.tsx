/**
 * The Skills panel: the skill library (instructions an agent follows for a kind of work, as
 * Claude Code Agent Skills) and which characters have which. Opened by pressing a bookshelf
 * in the office, or from a character's card in the Characters view.
 *
 * Two tabs. By character: pick a character, tick its skills. Library: write, change or delete
 * a skill, and tick the characters that have it. Nothing here changes the library itself:
 * every action is a message (saveSkill, removeSkill, setCharacterSkills) and the panel
 * redraws from the server's skillsLoaded, so every office shows the same library.
 */

import { useEffect, useState } from 'react';

import type { CharacterProfile, Skill } from '../../../core/src/messages.js';
import {
  MAX_SKILL_DESCRIPTION_LENGTH,
  MAX_SKILL_INSTRUCTIONS_LENGTH,
  MAX_SKILL_NAME_LENGTH,
  MAX_SKILLS_PER_CHARACTER,
  skillId,
} from '../../../core/src/skills.js';
import { useCast } from '../characters/castStore.js';
import { ArmedButton } from '../characters/ui/ArmedButton.js';
import { CharacterMugShot } from '../components/CharacterMugShot.js';
import { Button } from '../components/ui/Button.js';
import { Modal } from '../components/ui/Modal.js';
import { CHARACTERS_VIEW_Z_INDEX } from '../constants.js';
import { transport } from '../transport/index.js';
import { closeSkillsPanel, useSkillLibrary, useSkillsPanel } from './skillStore.js';

const FIELD = 'text-sm py-2 px-4 bg-bg border-2 border-border rounded-none text-text';

type Tab = 'characters' | 'library';

interface SkillsModalProps {
  /** A read-only office shows the library but changes nothing. */
  readOnly: boolean;
}

export function SkillsModal({ readOnly }: SkillsModalProps) {
  const panel = useSkillsPanel();
  const [tab, setTab] = useState<Tab>('characters');
  useEffect(() => {
    if (panel.open) setTab(panel.characterId ? 'characters' : 'library');
  }, [panel.open, panel.characterId]);

  return (
    <Modal
      isOpen={panel.open}
      onClose={closeSkillsPanel}
      title="Skills"
      className="w-[min(1000px,100%)]"
      // Above the Characters view, which can open it.
      zIndex={CHARACTERS_VIEW_Z_INDEX + 10}
    >
      <div data-testid="skills" className="flex flex-col gap-8 px-10 pb-6">
        <p className="text-sm text-text-muted m-0">
          A skill is what an agent should know for a kind of work: how to deploy a project, how to
          run its tests. Give skills to characters: every agent wearing one gets them when it starts
          or wakes up.
        </p>
        <div className="flex gap-2" role="tablist" aria-label="Skills view">
          <Button
            role="tab"
            size="sm"
            variant={tab === 'characters' ? 'active' : 'ghost'}
            aria-selected={tab === 'characters'}
            onClick={() => setTab('characters')}
          >
            By character
          </Button>
          <Button
            role="tab"
            size="sm"
            variant={tab === 'library' ? 'active' : 'ghost'}
            aria-selected={tab === 'library'}
            onClick={() => setTab('library')}
          >
            Library
          </Button>
        </div>
        {tab === 'characters' ? (
          <ByCharacter
            readOnly={readOnly}
            initialCharacterId={panel.characterId}
            onOpenLibrary={() => setTab('library')}
          />
        ) : (
          <Library readOnly={readOnly} />
        )}
      </div>
    </Modal>
  );
}

/** The cast with each character's index (its palette), skipping any without an id. */
function useCharacters(): Array<{ profile: CharacterProfile; palette: number; id: string }> {
  const cast = useCast();
  return cast.profiles.flatMap((profile, palette) =>
    profile.id ? [{ profile, palette, id: profile.id }] : [],
  );
}

/** Give or take a skill from a character: the new list, sent whole. */
function toggleSkill(current: readonly string[], skill: string, characterId: string): void {
  const next = current.includes(skill)
    ? current.filter((s) => s !== skill)
    : [...current, skill].slice(0, MAX_SKILLS_PER_CHARACTER);
  transport.send({ type: 'setCharacterSkills', characterId, skills: next });
}

function ByCharacter({
  readOnly,
  initialCharacterId,
  onOpenLibrary,
}: {
  readOnly: boolean;
  initialCharacterId?: string;
  onOpenLibrary: () => void;
}) {
  const characters = useCharacters();
  const { skills, characterSkills } = useSkillLibrary();
  const [selected, setSelected] = useState<string | undefined>(initialCharacterId);
  const current = characters.find((c) => c.id === selected) ?? characters[0];
  const theirs = current ? (characterSkills[current.id] ?? []) : [];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap gap-4" role="listbox" aria-label="Characters">
        {characters.map((c) => {
          const count = characterSkills[c.id]?.length ?? 0;
          return (
            <button
              key={c.id}
              type="button"
              role="option"
              aria-selected={c.id === current?.id}
              onClick={() => setSelected(c.id)}
              className={`flex flex-col items-center gap-2 p-4 border-2 cursor-pointer bg-bg-dark ${
                c.id === current?.id ? 'border-accent' : 'border-border hover:border-text-muted'
              }`}
            >
              <CharacterMugShot palette={c.palette} repeat={0} />
              <span className="text-xs text-text">{c.profile.name || `char_${c.palette}`}</span>
              <span className="text-2xs text-text-muted">
                {count === 0 ? 'no skill' : `${count} skill${count > 1 ? 's' : ''}`}
              </span>
            </button>
          );
        })}
      </div>

      {current && (
        <section
          aria-label={`Skills of ${current.profile.name || `char_${current.palette}`}`}
          className="flex flex-col gap-4 p-6 border-2 border-border bg-bg-dark"
        >
          <h3 className="m-0 text-base text-text">
            {current.profile.name || `char_${current.palette}`}
            {current.profile.roles?.length ? (
              <span className="text-sm text-text-muted"> · {current.profile.roles.join(', ')}</span>
            ) : null}
          </h3>
          {skills.length === 0 ? (
            <span className="text-sm text-text-muted">
              No skill in the library yet.{' '}
              <Button size="sm" onClick={onOpenLibrary}>
                Write one
              </Button>
            </span>
          ) : (
            skills.map((skill) => (
              <label
                key={skill.id}
                className="flex items-start gap-6 py-2 cursor-pointer"
                data-testid="character-skill"
              >
                <input
                  type="checkbox"
                  className="mt-2"
                  checked={theirs.includes(skill.id)}
                  disabled={readOnly}
                  onChange={() => toggleSkill(theirs, skill.id, current.id)}
                />
                <span className="flex flex-col">
                  <span className="text-sm text-text">{skill.name}</span>
                  <span className="text-xs text-text-muted">{skill.description}</span>
                </span>
              </label>
            ))
          )}
          <span className="text-2xs text-text-muted">
            Its agents get these skills when they start or wake up; one already running keeps the
            ones it started with.
          </span>
        </section>
      )}
    </div>
  );
}

interface Draft {
  /** The skill being edited (its id), or undefined for a new one. */
  id?: string;
  name: string;
  description: string;
  instructions: string;
}

const EMPTY: Draft = { name: '', description: '', instructions: '' };
const draftOf = (skill: Skill): Draft => ({
  id: skill.id,
  name: skill.name,
  description: skill.description,
  instructions: skill.instructions,
});

function Library({ readOnly }: { readOnly: boolean }) {
  const { skills, characterSkills } = useSkillLibrary();
  const characters = useCharacters();
  const [draft, setDraft] = useState<Draft>(() => (skills[0] ? draftOf(skills[0]) : EMPTY));
  // A save that renames the skill: follow it once the library comes back.
  const [awaiting, setAwaiting] = useState<string | null>(null);
  useEffect(() => {
    if (!awaiting) return;
    const saved = skills.find((s) => s.id === awaiting);
    if (saved) {
      setDraft(draftOf(saved));
      setAwaiting(null);
    }
  }, [skills, awaiting]);

  const id = skillId(draft.name);
  const taken = id !== null && id !== draft.id && skills.some((s) => s.id === id);
  const problem = !draft.name.trim()
    ? 'A skill needs a name.'
    : !id
      ? 'Its name needs a letter or a digit.'
      : taken
        ? 'Another skill already has this name.'
        : !draft.description.trim()
          ? 'Say when to use it: the agent decides by this.'
          : null;
  const saved = draft.id ? skills.find((s) => s.id === draft.id) : undefined;
  const dirty =
    !saved ||
    saved.name !== draft.name.trim() ||
    saved.description !== draft.description.trim() ||
    saved.instructions !== draft.instructions.trim();

  const save = () => {
    if (problem || !id) return;
    transport.send({
      type: 'saveSkill',
      skill: {
        id,
        name: draft.name.trim(),
        description: draft.description.trim(),
        instructions: draft.instructions.trim(),
      },
      ...(draft.id ? { previousId: draft.id } : {}),
    });
    setAwaiting(id);
  };

  return (
    <div className="grid gap-8 [grid-template-columns:minmax(180px,260px)_1fr] max-[640px]:grid-cols-1">
      <nav aria-label="Library" className="flex flex-col gap-2">
        {!readOnly && (
          <Button size="sm" icon="plus" onClick={() => setDraft(EMPTY)}>
            New skill
          </Button>
        )}
        {skills.length === 0 && (
          <span className="text-xs text-text-muted py-4">The library is empty.</span>
        )}
        {skills.map((skill) => (
          <button
            key={skill.id}
            type="button"
            data-testid="library-skill"
            aria-current={skill.id === draft.id}
            onClick={() => setDraft(draftOf(skill))}
            className={`flex flex-col items-start text-left p-4 border-2 cursor-pointer bg-bg-dark ${
              skill.id === draft.id ? 'border-accent' : 'border-border hover:border-text-muted'
            }`}
          >
            <span className="text-sm text-text">{skill.name}</span>
            <span className="text-2xs text-text-muted line-clamp-2">{skill.description}</span>
          </button>
        ))}
      </nav>

      <form
        aria-label={draft.id ? `Skill ${draft.name}` : 'New skill'}
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <label className="flex flex-col gap-2 text-xs text-text-muted">
          Name
          <input
            type="text"
            value={draft.name}
            disabled={readOnly}
            maxLength={MAX_SKILL_NAME_LENGTH}
            placeholder="Grassland: deploy and test"
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            className={FIELD}
          />
          {id && <span className="text-2xs">Loads as pixel-agents:{id}</span>}
        </label>
        <label className="flex flex-col gap-2 text-xs text-text-muted">
          When to use it
          <textarea
            value={draft.description}
            disabled={readOnly}
            rows={2}
            maxLength={MAX_SKILL_DESCRIPTION_LENGTH}
            placeholder="Deploying or testing the Grassland project: the steps, in order."
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            className={`${FIELD} resize-y`}
          />
        </label>
        <label className="flex flex-col gap-2 text-xs text-text-muted">
          Instructions
          <textarea
            value={draft.instructions}
            disabled={readOnly}
            rows={10}
            maxLength={MAX_SKILL_INSTRUCTIONS_LENGTH}
            placeholder={
              '1. Run the tests: npm test\n2. Build: npm run build\n3. Deploy: ./deploy.sh staging\n4. Check https://staging… answers'
            }
            onChange={(e) => setDraft({ ...draft, instructions: e.target.value })}
            className={`${FIELD} resize-y`}
          />
        </label>

        {saved && (
          <fieldset className="flex flex-col gap-3 border-2 border-border p-4 m-0">
            <legend className="text-xs text-text-muted px-2">Characters with this skill</legend>
            <div className="flex flex-wrap gap-4">
              {characters.map((c) => {
                const theirs = characterSkills[c.id] ?? [];
                const has = theirs.includes(saved.id);
                const name = c.profile.name || `char_${c.palette}`;
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={has}
                    aria-label={`${name} has ${saved.name}`}
                    disabled={readOnly}
                    onClick={() => toggleSkill(theirs, saved.id, c.id)}
                    className={`flex flex-col items-center gap-1 p-3 border-2 cursor-pointer ${
                      has ? 'border-accent bg-active-bg' : 'border-border bg-bg-dark opacity-60'
                    }`}
                  >
                    <CharacterMugShot palette={c.palette} repeat={0} zoom={1} />
                    <span className="text-2xs text-text">{name}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>
        )}

        {!readOnly && (
          <div className="flex flex-wrap items-center gap-6">
            <Button
              type="submit"
              variant="accent"
              size="md"
              icon="save"
              disabled={problem !== null || !dirty}
            >
              {saved ? 'Save' : 'Add to the library'}
            </Button>
            {saved && (
              <ArmedButton
                className="text-sm py-2 px-8 border-2 border-border bg-btn-bg cursor-pointer"
                label="Delete"
                confirmLabel="Press again to delete"
                onConfirm={() => {
                  transport.send({ type: 'removeSkill', id: saved.id });
                  setDraft(EMPTY);
                }}
              />
            )}
            {problem && draft.name.trim() !== '' && (
              <span className="text-xs text-text-muted">{problem}</span>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
