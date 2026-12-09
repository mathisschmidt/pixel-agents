import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';

import type { CharacterProfile } from '../../core/src/characterProfiles.js';
import {
  parseCharacterSkills,
  parseSkillMarkdown,
  skillFrom,
  skillId,
  skillMarkdown,
} from '../../core/src/skills.js';
import { parseQuickTasks, quickTaskFrom } from '../../core/src/tasks.js';
import { characterProfilesFile } from '../src/characterProfilesStore.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import { QuitGuard, quitWarning } from '../src/quitGuard.js';
import {
  characterSkills,
  handleSkillClientMessage,
  listSkills,
  removeSkill,
  saveSkill,
  setCharacterSkills,
  skillBundleFor,
  skillsDir,
} from '../src/skills/skillLibrary.js';
import {
  getQuickTasks,
  handleQuickTaskClientMessage,
  removeQuickTask,
  saveQuickTask,
} from '../src/taskBoard/quickTasks.js';

const deploy = {
  name: 'Grassland: deploy & test',
  description: 'Deploying or testing Grassland: the steps, in order.',
  instructions: '1. npm test\n2. ./deploy.sh staging',
};

describe('skills (core)', () => {
  it('names a skill folder from its name', () => {
    expect(skillId('Grassland: deploy & test')).toBe('grassland-deploy-test');
    expect(skillId('  Déployer   Été ')).toBe('deployer-ete');
    expect(skillId('!!!')).toBeNull();
    expect(skillId('x'.repeat(100))).toHaveLength(64);
  });

  it('writes SKILL.md as Claude Code reads it, and reads it back', () => {
    const skill = skillFrom({ ...deploy, description: 'Use: "quotes", colons\nand lines' })!;
    const markdown = skillMarkdown(skill);
    expect(markdown).toMatch(/^---\nname: grassland-deploy-test\ndescription: "Use: \\"quotes\\"/);
    expect(parseSkillMarkdown(skill.id, markdown)).toEqual(skill);
  });

  it('reads a skill written by hand', () => {
    const hand = [
      '---',
      'name: release',
      'description: >-',
      '  Cut a release:',
      '  tag, changelog, publish.',
      'allowed-tools: Bash',
      '---',
      '',
      'Run `npm version`.',
    ].join('\n');
    expect(parseSkillMarkdown('release', hand)).toEqual({
      id: 'release',
      name: 'release',
      description: 'Cut a release: tag, changelog, publish.',
      instructions: 'Run `npm version`.',
    });
    expect(parseSkillMarkdown('release', '# no front matter')).toBeNull();
    expect(parseSkillMarkdown('../evil', hand)).toBeNull();
  });

  it('keeps only real characters and skills in the assignments', () => {
    expect(
      parseCharacterSkills(
        { 'char-1': ['deploy', 'deploy', 'Bad Id', 'gone'], '../x': ['deploy'], c2: 'deploy' },
        new Set(['deploy']),
      ),
    ).toEqual({ 'char-1': ['deploy'] });
  });
});

describe('the skill library (~/.pixel-agents/skills)', () => {
  beforeEach(() => {
    fs.rmSync(path.join(os.homedir(), '.pixel-agents'), { recursive: true, force: true });
  });

  it('saves a skill as a folder with SKILL.md, renames it, deletes it', () => {
    const saved = saveSkill(deploy)!;
    expect(saved.id).toBe('grassland-deploy-test');
    const file = path.join(skillsDir(), saved.id, 'SKILL.md');
    expect(fs.readFileSync(file, 'utf-8')).toContain('# Grassland: deploy & test');
    fs.writeFileSync(path.join(skillsDir(), saved.id, 'deploy.sh'), 'echo hi'); // a script beside it
    expect(setCharacterSkills('char-1', [saved.id, 'unknown'])).toBe(true);
    expect(characterSkills()).toEqual({ 'char-1': ['grassland-deploy-test'] });

    // Renamed: the folder moves with its script, and the character keeps it.
    const renamed = saveSkill({ ...deploy, name: 'Grassland ops' }, saved.id)!;
    expect(renamed.id).toBe('grassland-ops');
    expect(fs.existsSync(path.join(skillsDir(), 'grassland-ops', 'deploy.sh'))).toBe(true);
    expect(fs.existsSync(path.join(skillsDir(), saved.id))).toBe(false);
    expect(characterSkills()).toEqual({ 'char-1': ['grassland-ops'] });

    // A name another skill has is refused.
    saveSkill({ ...deploy, name: 'Reviews', description: 'Reviewing a PR.' });
    expect(saveSkill({ ...deploy, name: 'reviews!' })).toBeNull();
    expect(listSkills().map((s) => s.name)).toEqual(['Grassland ops', 'Reviews']);

    expect(removeSkill('grassland-ops')).toBe(true);
    expect(fs.existsSync(path.join(skillsDir(), 'grassland-ops'))).toBe(false);
    expect(characterSkills()).toEqual({});
  });

  it('answers every office message with the whole library', () => {
    const sent: Array<Record<string, unknown>> = [];
    handleSkillClientMessage({ type: 'saveSkill', skill: deploy }, (m) => sent.push(m));
    handleSkillClientMessage(
      { type: 'setCharacterSkills', characterId: 'c1', skills: ['grassland-deploy-test'] },
      (m) => sent.push(m),
    );
    expect(sent.at(-1)).toMatchObject({
      type: 'skillsLoaded',
      skills: [expect.objectContaining({ id: 'grassland-deploy-test' })],
      characterSkills: { c1: ['grassland-deploy-test'] },
    });
    expect(handleSkillClientMessage({ type: 'addTask' }, () => {})).toBe(false);
  });

  it("gathers a character's skills into the bundle its agents load", () => {
    const profile = { id: 'char-7', name: 'Ops' } as CharacterProfile;
    characterProfilesFile.set([profile]);
    expect(skillBundleFor(0)).toBeUndefined(); // no skills yet
    const saved = saveSkill(deploy)!;
    setCharacterSkills('char-7', [saved.id]);

    const bundle = skillBundleFor(0)!;
    expect(path.basename(bundle)).toBe('pixel-agents');
    expect(fs.readFileSync(path.join(bundle, 'skills', saved.id, 'SKILL.md'), 'utf-8')).toContain(
      'name: grassland-deploy-test',
    );
    // Taken away: the next start loads nothing, and nothing is left behind.
    setCharacterSkills('char-7', []);
    expect(skillBundleFor(0)).toBeUndefined();
    expect(fs.existsSync(bundle)).toBe(false);
    expect(skillBundleFor(undefined)).toBeUndefined();
  });

  it('Claude loads the bundle as a plugin for that session', () => {
    const launch = claudeProvider.buildLaunchCommand!('s-1', '/p', {
      resume: true,
      prompt: 'Deploy',
      skillsDir: '/b/pixel-agents',
    });
    expect(launch.args).toEqual(['--resume', 's-1', '--plugin-dir', '/b/pixel-agents', 'Deploy']);
  });
});

describe('quick tasks', () => {
  beforeEach(() => {
    fs.rmSync(path.join(os.homedir(), '.pixel-agents'), { recursive: true, force: true });
    for (const q of getQuickTasks()) removeQuickTask(q.id);
  });

  it('reads them leniently: a label from the title, bad entries dropped', () => {
    expect(quickTaskFrom({ title: 'Check no regression', role: 'tester' }, () => 'q1')).toEqual({
      id: 'q1',
      label: 'Check no regression',
      title: 'Check no regression',
      details: '',
      role: 'tester',
    });
    expect(
      parseQuickTasks([{ id: 'a', title: 'x' }, { id: 'a', title: 'y' }, { title: '' }]),
    ).toEqual([{ id: 'a', label: 'x', title: 'x', details: '' }]);
    expect(parseQuickTasks('nope')).toBeNull();
  });

  it('adds, edits and removes them, answering with the whole list', () => {
    const sent: Array<Record<string, unknown>> = [];
    const send = (m: Record<string, unknown>) => sent.push(m);
    handleQuickTaskClientMessage(
      {
        type: 'saveQuickTask',
        quickTask: {
          id: '',
          label: 'No regression',
          title: 'Run the full test suite',
          details: 'npm test; report failures',
        },
      },
      send,
    );
    const [quick] = getQuickTasks();
    expect(quick).toMatchObject({ label: 'No regression', title: 'Run the full test suite' });
    expect(saveQuickTask({ ...quick, label: 'Regressions' })?.id).toBe(quick.id);
    expect(getQuickTasks()).toHaveLength(1);
    expect(getQuickTasks()[0].label).toBe('Regressions');
    handleQuickTaskClientMessage({ type: 'removeQuickTask', id: quick.id }, send);
    expect(sent.at(-1)).toEqual({ type: 'quickTasksLoaded', quickTasks: [] });
  });
});

describe('quitting with sessions running', () => {
  it('warns first, then quits on a second Ctrl+C in time', () => {
    let now = 0;
    let sessions = 2;
    const guard = new QuitGuard(
      () => sessions,
      5000,
      () => now,
    );
    expect(guard.press()).toBe('warn');
    now = 4000;
    expect(guard.press()).toBe('quit');

    const late = new QuitGuard(
      () => sessions,
      5000,
      () => now,
    );
    expect(late.press()).toBe('warn');
    now = 20_000;
    expect(late.press()).toBe('warn'); // too late: it warns again
    sessions = 0;
    expect(late.press()).toBe('quit'); // nothing would stop
    expect(quitWarning(1)).toContain('1 agent session is running');
  });
});
