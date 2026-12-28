/**
 * The Characteristics tab: what a character IS, beside the tabs for how it looks. Its name and
 * nickname (the short name a Linear ticket shows for it), its roles (it takes the task
 * board's tasks whose every label it has), its Directory (global, or one
 * Directory, where alone it is offered and launched), its skills, and whether it is at work
 * in the office now (one character runs one session at a time).
 *
 * Name, nickname, roles and Directory are part of the profile: they change the draft, saved with the
 * rest by Save. Skills are the library's (character-skills.json), set at once by id.
 */

import { type FormEvent, useState } from 'react';

import { directoryOf } from '../../../../core/src/characterDirectories.js';
import type { CharacterProfile } from '../../../../core/src/characterProfiles.js';
import { officeMcpsFor } from '../../../../core/src/mcp.js';
import { MAX_SKILLS_PER_CHARACTER } from '../../../../core/src/skills.js';
import {
  cleanRoles,
  MAX_NICKNAME_LENGTH,
  MAX_ROLE_LENGTH,
  normalizeRole,
} from '../../../../core/src/tasks.js';
import { PixelIcon } from '../../components/ui/PixelIcon.js';
import { McpLight } from '../../mcp/McpModal.js';
import { openMcpPanel, useMcp } from '../../mcp/mcpStore.js';
import { openSkillsPanel, useSkillLibrary } from '../../skills/skillStore.js';
import { transport } from '../../transport/index.js';
import { castStore } from '../castStore.js';
import { useOfficeCast } from '../launchCheck.js';
import { ArmedButton } from './ArmedButton.js';
import { useCastActions } from './castActions.js';
import { useStudio } from './studio.js';
import { ViewButton } from './ViewButton.js';

const ROLE_LIST_ID = 'chv-role-suggestions';
const pathKey = (p: string) => p.replace(/[\\/]+$/, '');

/** `draft`'s roles set to `roles` (none: the field is left out). */
function setRoles(draft: CharacterProfile, roles: readonly string[]): void {
  const clean = cleanRoles(roles);
  delete draft.role;
  if (clean.length > 0) draft.roles = clean;
  else delete draft.roles;
}

/** `draft` attached to the Directory at `path`, or global for ''. */
function setDirectory(draft: CharacterProfile, path: string): void {
  if (path) draft.directory = path;
  else delete draft.directory;
}

export function CharacteristicsPanel() {
  const { profile, cast, edit, phone } = useStudio();
  const { directories, worn, resettable } = useOfficeCast();
  const actions = useCastActions();
  const roles = cleanRoles(profile.roles);
  const home = directoryOf(profile);
  const listed = home === undefined || directories.some((d) => pathKey(d.path) === pathKey(home));
  // The roles other characters have, to pick from as one types.
  const known = new Map<string, string>();
  for (const p of cast.profiles) {
    for (const role of cleanRoles(p.roles)) known.set(normalizeRole(role), role);
  }
  for (const role of roles) known.delete(normalizeRole(role));
  // At work: an agent in the office wears it (agents wear the saved list's indices).
  const savedIndex = castStore.getState().profiles.findIndex((p) => p.id === profile.id);
  const agentId = savedIndex >= 0 ? worn.get(savedIndex) : undefined;
  const atWork = agentId !== undefined;

  return (
    <div className="chv-slot chv-traits" data-testid="characteristics">
      {!phone && <h2 className="chv-slot-head">Characteristics</h2>}

      <section className="chv-colors">
        <h2>Name</h2>
        <input
          className="chv-field"
          value={profile.name ?? ''}
          placeholder={`char_${cast.current}`}
          aria-label="Name"
          onChange={(e) => {
            const name = e.target.value;
            edit((draft) => {
              draft.name = name;
            });
          }}
        />
      </section>

      <section className="chv-colors">
        <h2>Nickname</h2>
        <p className="chv-hint">
          A short name. On a Linear board it is the label that shows which character works a ticket.
          Empty: its name.
        </p>
        <input
          className="chv-field"
          value={profile.nickname ?? ''}
          placeholder={profile.name?.trim() || `char_${cast.current}`}
          maxLength={MAX_NICKNAME_LENGTH}
          aria-label="Nickname"
          data-testid="character-nickname"
          onChange={(e) => {
            const nickname = e.target.value;
            edit((draft) => {
              if (nickname.trim()) draft.nickname = nickname;
              else delete draft.nickname;
            });
          }}
        />
      </section>

      <section className="chv-colors">
        <h2>Roles</h2>
        <p className="chv-hint">
          It takes the task board&apos;s tasks whose every label (or role) it has: a ticket labelled
          dev and pixel goes to a dev of pixel. Without a role, it never gets a task.
        </p>
        <RoleChips roles={roles} onChange={(next) => edit((draft) => setRoles(draft, next))} />
        <datalist id={ROLE_LIST_ID}>
          {[...known.values()].map((role) => (
            <option key={role} value={role} />
          ))}
        </datalist>
      </section>

      <section className="chv-colors">
        <h2>Directory</h2>
        <p className="chv-hint">
          Global, it works in every Directory. Attached to one, it works only there and no other
          Directory offers it.
        </p>
        <select
          className="chv-field"
          aria-label="Directory"
          value={home ?? ''}
          onChange={(e) => {
            const path = e.target.value;
            edit((draft) => setDirectory(draft, path));
          }}
        >
          <option value="">Global (every Directory)</option>
          {directories.map((d) => (
            <option key={d.path} value={d.path}>
              {d.name}
            </option>
          ))}
          {!listed && home !== undefined && <option value={home}>{home}</option>}
        </select>
        {!listed && (
          <p className="chv-hint">Its Directory is not in the Directory list of this office.</p>
        )}
      </section>

      <section className="chv-colors">
        <h2>Skills</h2>
        <p className="chv-hint">
          What its agents know how to do: given when they start or wake. Set at once, no Save
          needed.
        </p>
        <SkillTicks characterId={profile.id} />
      </section>

      <section className="chv-colors">
        <h2>MCP servers</h2>
        <p className="chv-hint">
          The tools its agents reach: the global servers, and those given to it or to one of its
          roles.
        </p>
        <McpLines character={profile} />
      </section>

      <section className="chv-colors">
        <h2>Sessions</h2>
        <p className="chv-hint">
          {atWork
            ? 'At work in the office now. Unless it is multi-session, one character runs one session at a time: duplicate it for another hand.'
            : 'Unless it is multi-session, one character runs one session at a time: duplicate it for another hand.'}
        </p>
        <label>
          <input
            type="checkbox"
            checked={profile.multiSession === true}
            onChange={(e) => {
              const on = e.target.checked;
              edit((draft) => {
                if (on) draft.multiSession = true;
                else delete draft.multiSession;
              });
            }}
          />
          <span>Multi-session: several sessions at once, each in other clothes</span>
        </label>
        {agentId !== undefined && resettable.has(agentId) && (
          <p className="chv-hint">
            Reset session starts it over with an empty context: same character, roles and skills.
            The old conversation stays in the history, and its task goes back to To do.
          </p>
        )}
        <div className="chv-traits-actions">
          {agentId !== undefined && resettable.has(agentId) && (
            <ArmedButton
              as={ViewButton}
              label="Reset session"
              confirmLabel={phone ? 'Tap to confirm' : 'Click to confirm'}
              onConfirm={() => transport.send({ type: 'resetAgentSession', id: agentId })}
            />
          )}
          <ViewButton icon="plus" onClick={actions.duplicate}>
            Duplicate
          </ViewButton>
          <ArmedButton
            as={ViewButton}
            label="Delete character"
            confirmLabel={phone ? 'Tap to confirm' : 'Click to confirm'}
            disabled={cast.profiles.length < 2}
            onConfirm={() => actions.remove(cast.current)}
          />
        </div>
      </section>
    </div>
  );
}

/** The roles as chips (× takes one off), and a field to add one. */
function RoleChips({
  roles,
  onChange,
}: {
  roles: readonly string[];
  onChange: (roles: string[]) => void;
}) {
  const [typed, setTyped] = useState('');
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!typed.trim()) return;
    onChange([...roles, typed]);
    setTyped('');
  };
  return (
    <>
      {roles.length > 0 && (
        <ul className="chv-chips">
          {roles.map((role) => (
            <li key={role} className="chv-chip">
              <span>{role}</span>
              <button
                type="button"
                aria-label={`Remove the role ${role}`}
                onClick={() => onChange(roles.filter((r) => r !== role))}
              >
                <PixelIcon name="close" scale={1} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="chv-role-add" onSubmit={add}>
        <input
          className="chv-field"
          value={typed}
          list={ROLE_LIST_ID}
          maxLength={MAX_ROLE_LENGTH}
          placeholder={roles.length === 0 ? '+ Role (frontend, reviewer…)' : '+ Another role'}
          aria-label="Add a role"
          onChange={(e) => setTyped(e.target.value)}
        />
        <ViewButton disabled={!typed.trim()} onClick={add}>
          Add
        </ViewButton>
      </form>
    </>
  );
}

/** Every skill of the library, ticked when the character has it. */
function SkillTicks({ characterId }: { characterId: string | undefined }) {
  const { skills, characterSkills } = useSkillLibrary();
  if (!characterId) return null;
  const mine = characterSkills[characterId] ?? [];
  const toggle = (skill: string) => {
    const next = mine.includes(skill)
      ? mine.filter((s) => s !== skill)
      : [...mine, skill].slice(0, MAX_SKILLS_PER_CHARACTER);
    transport.send({ type: 'setCharacterSkills', characterId, skills: next });
  };
  return (
    <>
      {skills.length === 0 ? (
        <p className="chv-hint">No skill in the library yet.</p>
      ) : (
        <ul className="chv-skill-list">
          {skills.map((skill) => (
            <li key={skill.id}>
              <label title={skill.description}>
                <input
                  type="checkbox"
                  checked={mine.includes(skill.id)}
                  onChange={() => toggle(skill.id)}
                />
                <span>{skill.name}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <ViewButton onClick={() => openSkillsPanel(characterId)}>Skill library…</ViewButton>
    </>
  );
}

/** The MCP servers its agents get, each with its light; pressing one opens it in the panel. */
function McpLines({ character }: { character: CharacterProfile }) {
  const mcp = useMcp();
  if (!mcp.loaded) return null;
  const office = new Set(
    officeMcpsFor(
      mcp.servers.filter((s) => s.scope === 'office'),
      character,
    ).map((s) => s.name),
  );
  const mine = mcp.servers.filter((s) => s.scope === 'global' || office.has(s.name));
  return (
    <>
      {mine.length === 0 ? (
        <p className="chv-hint">None yet.</p>
      ) : (
        <ul className="chv-skill-list">
          {mine.map((s) => (
            <li key={s.name}>
              <button
                type="button"
                className="chv-mcp-line"
                onClick={() => openMcpPanel({ name: s.name })}
              >
                <McpLight state={s.health.state} />
                <span>{s.name}</span>
                <span className="chv-hint">{s.scope === 'global' ? 'Global' : 'Given'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <ViewButton onClick={() => openMcpPanel()}>MCP servers…</ViewButton>
    </>
  );
}
