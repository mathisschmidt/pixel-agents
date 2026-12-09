/**
 * The task board's rules: what a valid task list is, who may take which task, and the
 * prompt an agent is handed.
 *
 * Pure (no DOM, no Node): the server owns the list (~/.pixel-agents/tasks.json) and hands
 * tasks out; the webview shows them and draws the roles. A task names the ROLE it needs,
 * never an agent: an agent's role is the role of the character it wears (profile.role).
 */

import { isRecord } from './isRecord.js';
import type { QuickTask, Task, TaskState } from './messages.js';

/** Every state, in the board's column order. */
export const TASK_STATES = ['todo', 'doing', 'waiting', 'done'] as const satisfies TaskState[];

/** Upper bound on a board, so a hand-edited or hostile file can't grow without limit. */
export const MAX_TASKS = 500;
/** Longest title kept (a task's title is a line, not a document). */
export const MAX_TASK_TITLE_LENGTH = 200;
/** Longest details kept. */
export const MAX_TASK_DETAILS_LENGTH = 8000;
/** Longest role kept (a character's role or a task's). */
export const MAX_ROLE_LENGTH = 60;

const TASK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const isState = (value: unknown): value is TaskState =>
  (TASK_STATES as readonly unknown[]).includes(value);

/** A role as the board compares it: trimmed, one space between words, lower case.
 *  Empty when there is none. */
export function normalizeRole(role: string | undefined): string {
  return (role ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Whether an agent whose character has `agentRole` may take a task needing `taskRole`.
 *  An agent without a role never takes a task; a task without one goes to any agent with one. */
export function roleTakes(agentRole: string | undefined, taskRole: string | undefined): boolean {
  const agent = normalizeRole(agentRole);
  if (!agent) return false;
  const task = normalizeRole(taskRole);
  return !task || task === agent;
}

/** The task an agent with `agentRole` takes next: the oldest To do one it may take. */
export function nextTaskFor(tasks: readonly Task[], agentRole: string | undefined): Task | null {
  let next: Task | null = null;
  for (const task of tasks) {
    if (task.state !== 'todo' || !roleTakes(agentRole, task.role)) continue;
    if (!next || task.createdAt < next.createdAt) next = task;
  }
  return next;
}

/** The task `agentId` is working on (doing, or waiting on the user), if any. */
export function taskOf(tasks: readonly Task[], agentId: number): Task | null {
  return (
    tasks.find((t) => t.agentId === agentId && (t.state === 'doing' || t.state === 'waiting')) ??
    null
  );
}

/** What the office types into an agent's terminal to hand it a task. */
export function taskPrompt(task: Task): string {
  const lines = [`Task from the Pixel Agents board: ${task.title}`];
  if (task.details.trim()) lines.push('', task.details.trim());
  lines.push(
    '',
    'Work on it now. When it is done, end with a short summary of what you did. If you cannot',
    'finish without me, ask me one precise question.',
  );
  return lines.join('\n');
}

/** A loose string cut to `max` characters, trimmed; undefined when it is not a string. */
function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' ? value.trim().slice(0, max) : undefined;
}

/** One task from a loose value, or null when it is not one. */
export function parseTask(value: unknown): Task | null {
  if (!isRecord(value)) return null;
  const title = text(value.title, MAX_TASK_TITLE_LENGTH);
  if (typeof value.id !== 'string' || !TASK_ID_RE.test(value.id) || !title) return null;
  if (!isState(value.state)) return null;
  const createdAt = value.createdAt;
  const updatedAt = value.updatedAt;
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null;
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return null;
  const task: Task = {
    id: value.id,
    title,
    details: text(value.details, MAX_TASK_DETAILS_LENGTH) ?? '',
    state: value.state,
    createdAt,
    updatedAt,
  };
  const role = text(value.role, MAX_ROLE_LENGTH);
  if (role) task.role = role;
  const working = value.state === 'doing' || value.state === 'waiting';
  if (working && typeof value.agentId === 'number' && Number.isInteger(value.agentId)) {
    task.agentId = value.agentId;
  }
  return task;
}

/**
 * The tasks in `value` when it is a bounded list; a malformed entry is dropped (one bad task
 * must not cost the whole board). Null when `value` is not a list at all. A working task
 * with no agent left goes back to To do: nobody would ever finish it.
 */
export function parseTasks(value: unknown): Task[] | null {
  if (!Array.isArray(value) || value.length > MAX_TASKS) return null;
  const seen = new Set<string>();
  const tasks: Task[] = [];
  for (const entry of value) {
    const task = parseTask(entry);
    if (!task || seen.has(task.id)) continue;
    seen.add(task.id);
    if ((task.state === 'doing' || task.state === 'waiting') && task.agentId === undefined) {
      task.state = 'todo';
    }
    tasks.push(task);
  }
  return tasks;
}

// ── Quick tasks ─────────────────────────────────────────────

/** Upper bound on the quick tasks (each is a button on the board). */
export const MAX_QUICK_TASKS = 40;
/** Longest button label kept. */
export const MAX_QUICK_TASK_LABEL_LENGTH = 40;

/** A quick task from a loose value (an office's form, the file), or null without a title.
 *  Its label defaults to its title; `id` is kept when it is one, else `newId` names it. */
export function quickTaskFrom(input: unknown, newId?: () => string): QuickTask | null {
  if (!isRecord(input)) return null;
  const title = text(input.title, MAX_TASK_TITLE_LENGTH);
  if (!title) return null;
  const id = typeof input.id === 'string' && TASK_ID_RE.test(input.id) ? input.id : newId?.();
  if (!id) return null;
  const label =
    text(input.label, MAX_QUICK_TASK_LABEL_LENGTH) || title.slice(0, MAX_QUICK_TASK_LABEL_LENGTH);
  const role = text(input.role, MAX_ROLE_LENGTH);
  return {
    id,
    label,
    title,
    details: text(input.details, MAX_TASK_DETAILS_LENGTH) ?? '',
    ...(role ? { role } : {}),
  };
}

/** The quick tasks from a loose value (quick-tasks.json): bad entries and repeated ids are
 *  dropped; null when it is not a list at all. */
export function parseQuickTasks(value: unknown): QuickTask[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  const quickTasks: QuickTask[] = [];
  for (const entry of value.slice(0, MAX_QUICK_TASKS)) {
    const quick = quickTaskFrom(entry);
    if (!quick || seen.has(quick.id)) continue;
    seen.add(quick.id);
    quickTasks.push(quick);
  }
  return quickTasks;
}
