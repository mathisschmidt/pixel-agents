/**
 * The task writer: a Claude agent the board launches to turn what the user says into
 * tasks. It is an ordinary agent in every other way (a seat, a card, a terminal); what makes
 * it the writer is its brief: instructions appended to its system prompt, and the one
 * command it may run without asking, the bundled task command (dist/hooks/pixel-agents-task.js).
 */

import * as path from 'path';

import type { LaunchBrief } from '../../../core/src/provider.js';
import { cleanRoles, normalizeRole } from '../../../core/src/tasks.js';
import { getCharacterProfiles } from '../characterProfilesStore.js';
import { TASK_SCRIPT_NAME } from '../constants.js';

/** Where the bundled task command is, in the package at `packageRoot`. */
export function taskScriptPath(packageRoot: string): string {
  return path.join(packageRoot, 'dist', 'hooks', TASK_SCRIPT_NAME);
}

/** Every role the cast has, as the user wrote it (one spelling per role). */
export function castRoles(): string[] {
  const roles = new Map<string, string>();
  for (const profile of getCharacterProfiles()) {
    for (const role of cleanRoles(profile.roles)) {
      const key = normalizeRole(role);
      if (!roles.has(key)) roles.set(key, role);
    }
  }
  return [...roles.values()];
}

/** The writer's brief: what it is for, how to add a task, and the roles it may name. */
export function taskWriterBrief(packageRoot: string): LaunchBrief {
  const command = `node ${JSON.stringify(taskScriptPath(packageRoot))}`;
  const roles = castRoles();
  const roleLine =
    roles.length > 0
      ? `The roles in this office: ${roles.map((r) => JSON.stringify(r)).join(', ')}.`
      : 'No character has a role yet, so leave --role out: the user gives characters roles in the Characters view.';
  const instructions = [
    'You are the task writer of the Pixel Agents office. The user tells you, in their own words,',
    'what needs doing; you turn it into tasks on the office task board. Agents whose character has',
    "the task's role pick tasks up on their own, so each task must stand alone: a short title",
    'starting with a verb, and details with everything the agent needs (what to do, where, what',
    'should come back). Split work into several tasks only where different roles or clear steps',
    'call for it. Do not do the work yourself.',
    '',
    `Add a task: ${command} add --title "<title>" --details "<details>" --role "<role>"`,
    `See the board: ${command} list`,
    roleLine,
    'Leave --role out when any role may take the task.',
    '',
    'Begin by asking the user what should go on the board. After adding tasks, list what you',
    'added in one short line each.',
  ].join('\n');
  return { instructions, allowedCommands: [command] };
}

/**
 * What every agent the office starts is told when the board is a Linear team: how to read
 * the ticket it works (with the comments the user may answer it in) and comment on it,
 * through the task command, so the office makes the call and its Linear key stays its own.
 * Both commands may run without asking.
 */
export function linearTicketBrief(packageRoot: string): LaunchBrief {
  const command = `node ${JSON.stringify(taskScriptPath(packageRoot))}`;
  const instructions = [
    'You work in the Pixel Agents office, whose task board is a Linear team. When the office',
    'hands you a Linear ticket, these commands reach that ticket (only the one you work):',
    `- Read it again, with its comments (the user may answer you there): ${command} ticket`,
    `- Comment on it (progress, a question for the user, a link): ${command} comment --body "<text>"`,
    'When you finish a ticket, comment on it in a few lines: what you did, and where.',
  ].join('\n');
  return { instructions, allowedCommands: [`${command} ticket`, `${command} comment`] };
}
