/**
 * The board's rules on Linear, pure: which of the team's tickets the office works and what
 * task each one is, which workflow states are the board's four columns, and what update
 * brings a ticket to the task the office wants.
 *
 * - A ticket in a To do state (Linear's "unstarted") with no label of the Agent group is
 *   up for grabs. One that has such a label is someone's: the office leaves it alone.
 * - A ticket that carries a label of the Agent group (or that this office claimed) is the
 *   office's: In Progress = doing, Blocked = waiting on the user, Done = done. Its label
 *   names the character working it (its nickname).
 * - Anything else (Backlog, Canceled, a ticket started by a person) is not on the board.
 * - The ticket's other labels are what it needs: a character takes it only if its roles hold
 *   every one of them (core/src/tasks.ts rolesTake).
 */

import type { Task, TaskState } from '../../../../core/src/messages.js';
import { normalizeRole } from '../../../../core/src/tasks.js';
import type { LinearIssue, LinearLabel, LinearState, LinearTeam } from './linearApi.js';

/** The workflow state ids behind the board's four columns. */
export type BoardStates = Record<TaskState, string>;

/** The team named `wanted` (its key or its name, any case), or, with none wanted, the only
 *  team. A string saying what is wrong otherwise. */
export function pickTeam(teams: readonly LinearTeam[], wanted?: string): LinearTeam | string {
  if (!wanted) {
    if (teams.length === 1) return teams[0];
    const keys = teams.map((t) => t.key).join(', ');
    return teams.length === 0
      ? 'the API key sees no team'
      : `the workspace has several teams (${keys}): set PIXEL_AGENTS_LINEAR_TEAM to one`;
  }
  const want = wanted.trim().toLowerCase();
  const team = teams.find((t) => t.key.toLowerCase() === want || t.name.toLowerCase() === want);
  return team ?? `no team "${wanted}" (teams: ${teams.map((t) => t.key).join(', ') || 'none'})`;
}

const byPosition = (a: LinearState, b: LinearState) => a.position - b.position;
const named = (thing: { name: string }, name: string) =>
  thing.name.trim().toLowerCase() === name.toLowerCase();

/**
 * The team's states for the board's columns: "Todo", "In Progress", `blockedName` and "Done"
 * by name, else the first state of the right type. Null for a column the team has no state
 * for (Blocked, the first time: the board creates it).
 */
export function pickStates(
  states: readonly LinearState[],
  blockedName: string,
): Record<TaskState, string | null> {
  const ofType = (type: string) => states.filter((s) => s.type === type).sort(byPosition);
  const pick = (type: string, name: string, skip?: string | null) =>
    ofType(type).find((s) => named(s, name))?.id ??
    ofType(type).find((s) => s.id !== skip)?.id ??
    null;
  const waiting = ofType('started').find((s) => named(s, blockedName))?.id ?? null;
  return {
    todo: pick('unstarted', 'Todo'),
    doing: pick('started', 'In Progress', waiting),
    waiting,
    done: pick('completed', 'Done'),
  };
}

/** The Agent label group the board uses: a group of that name in the team, else one of the
 *  workspace's. */
export function pickAgentGroup(
  labels: readonly LinearLabel[],
  teamId: string,
  groupName: string,
): LinearLabel | null {
  const groups = labels.filter((l) => l.isGroup && named(l, groupName));
  return groups.find((l) => l.team?.id === teamId) ?? groups.find((l) => !l.team) ?? null;
}

/** The labels on `issue` that say which character works it (those in the Agent group). */
export function agentLabelsOf(
  issue: LinearIssue,
  agentGroupId: string,
): { id: string; name: string }[] {
  return issue.labels.nodes.filter((l) => l.parent?.id === agentGroupId);
}

/** The labels a ticket needs of its character: every label but the Agent group's, as named. */
export function neededLabelsOf(issue: LinearIssue, agentGroupId: string): string[] {
  return issue.labels.nodes
    .filter((l) => l.id !== agentGroupId && l.parent?.id !== agentGroupId)
    .map((l) => l.name);
}

export interface IssueContext {
  agentGroupId: string;
  states: BoardStates;
  /** Whether this office claimed the ticket (its write may not have reached Linear's label). */
  claimed(ref: string): boolean;
  /** The agent working a ticket the office holds, from the character named by its Agent
   *  label (`nickname`), undefined when no agent in the office wears it. */
  agentFor(ref: string, nickname: string | undefined): number | undefined;
}

const time = (iso: string) => {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
};

/** The task a ticket is on the office's board, or null when the office doesn't work it. */
export function issueToTask(issue: LinearIssue, ctx: IssueContext): Task | null {
  const agentLabels = agentLabelsOf(issue, ctx.agentGroupId);
  const held = agentLabels.length > 0 || ctx.claimed(issue.identifier);
  let state: TaskState;
  switch (issue.state.type) {
    case 'unstarted':
      if (agentLabels.length > 0) return null; // someone's, back in To do: left alone
      state = 'todo';
      break;
    case 'started':
      if (!held) return null; // a person's work
      state = issue.state.id === ctx.states.waiting ? 'waiting' : 'doing';
      break;
    case 'completed':
      if (!held) return null;
      state = 'done';
      break;
    default:
      return null;
  }
  const task: Task = {
    id: issue.identifier,
    ref: issue.identifier,
    url: issue.url,
    title: issue.title,
    details: issue.description ?? '',
    labels: neededLabelsOf(issue, ctx.agentGroupId),
    state,
    createdAt: time(issue.createdAt),
    updatedAt: time(issue.updatedAt),
  };
  if (state !== 'todo') {
    const agentId = ctx.agentFor(issue.identifier, agentLabels[0]?.name);
    if (agentId !== undefined) task.agentId = agentId;
  }
  return task;
}

/** What Linear's issueUpdate takes, as far as the board uses it. */
export interface IssueUpdateInput {
  title?: string;
  description?: string;
  stateId?: string;
  addedLabelIds?: string[];
  removedLabelIds?: string[];
}

/**
 * The update that brings `issue` to the task the office wants: its column, the Agent label of
 * the character working it (`agentLabelId`, when it has an agent; a task back in To do loses
 * its Agent label; a done one keeps it), its title and details. Null when it is there already.
 */
export function updateFor(
  issue: LinearIssue,
  desired: Task,
  states: BoardStates,
  agentGroupId: string,
  agentLabelId: string | undefined,
): IssueUpdateInput | null {
  const input: IssueUpdateInput = {};
  const stateId = states[desired.state];
  if (stateId && stateId !== issue.state.id) input.stateId = stateId;
  const current = agentLabelsOf(issue, agentGroupId).map((l) => l.id);
  if (desired.agentId !== undefined && agentLabelId) {
    if (!current.includes(agentLabelId)) input.addedLabelIds = [agentLabelId];
    const others = current.filter((id) => id !== agentLabelId);
    if (others.length > 0) input.removedLabelIds = others;
  } else if (desired.state === 'todo' && current.length > 0) {
    input.removedLabelIds = current;
  }
  if (desired.title.trim() && desired.title !== issue.title) input.title = desired.title;
  if (desired.details !== (issue.description ?? '')) input.description = desired.details;
  return Object.keys(input).length > 0 ? input : null;
}

/** The label named `name` (any case, any spacing) among `labels` a team's tickets may carry:
 *  the team's or the workspace's, never a group nor one inside the Agent group. */
export function findLabel(
  labels: readonly LinearLabel[],
  name: string,
  teamId: string,
  agentGroupId: string,
): LinearLabel | undefined {
  const want = normalizeRole(name);
  return labels.find(
    (l) =>
      !l.isGroup &&
      l.parent?.id !== agentGroupId &&
      (l.team === null || l.team.id === teamId) &&
      normalizeRole(l.name) === want,
  );
}
