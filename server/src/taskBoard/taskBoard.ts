/**
 * The task board's tasks: ~/.pixel-agents/tasks.json, shared by every office on the host
 * (both surfaces, several of either) and hand-editable. The ONE owner of the file: every
 * change goes through changeTasks, which writes it and broadcasts the whole board, so every
 * office, and the TaskDispatcher listening to the same broadcasts, follows.
 *
 * Or, when a RemoteTaskBoard is set (the standalone server linked to Linear), the tasks live
 * THERE: the board here is a mirror the remote refreshes (replaceTasks), tasks.json is neither
 * read nor written, and every change made here (the dispatcher's claims and settlements, an
 * office's edits) still goes through changeTasks, which sends it on to the remote.
 */

import { isRecord } from '../../../core/src/isRecord.js';
import { newLocalId } from '../../../core/src/localId.js';
import type { LinearBoard, Task, TasksLoaded, TaskState } from '../../../core/src/messages.js';
import {
  MAX_ROLE_LENGTH,
  MAX_TASK_DETAILS_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  MAX_TASKS,
  parseTasks,
  TASK_STATES,
} from '../../../core/src/tasks.js';
import { MAX_TASK_COMMENT_LENGTH, TASKS_FILE_NAME } from '../constants.js';
import {
  cachedJsonFile,
  type JsonFileWatcher,
  watchJsonFile,
  writeJsonAtomic,
} from '../jsonFileWatcher.js';

type Broadcast = (message: Record<string, unknown>) => void;

/** A board that lives in another tool (a Linear team). */
export interface RemoteTaskBoard {
  /** Send on a change made here: the tasks before and after it (only the ones whose state,
   *  agent, title or details changed matter). */
  push(before: readonly Task[], after: readonly Task[]): void;
  /** Create a task there (an office's form, the task command). It shows up on the board
   *  with the next refresh. The task, or null when it could not be created. */
  create(input: { title: string; details: string; role?: string }): Promise<Task | null>;
  /** Take a task off the board there. */
  remove(id: string): Promise<boolean>;
  /** What the offices show of where the board lives (null until it is set up). */
  describe(): LinearBoard | null;
  /** The ticket behind task `id` as it is there now, with its comments (oldest first). */
  ticket(id: string): Promise<TicketView | null>;
  /** Add a comment by agent `agentId` to task `id`; the comment's link, or null. */
  comment(id: string, body: string, agentId: number): Promise<string | null>;
}

/** One comment on a ticket. */
export interface TicketComment {
  author: string;
  body: string;
  createdAt: number;
}

/** A task as the task command shows it to the agent working it. */
export interface TicketView {
  task: Task;
  comments: TicketComment[];
}

let remote: RemoteTaskBoard | null = null;

/** Keep the board in `board` from now on (set once, at startup). The mirror starts empty,
 *  until the remote's first replaceTasks. */
export function setRemoteTaskBoard(board: RemoteTaskBoard): void {
  remote = board;
  tasksFile.set([]);
}

/** The remote's view of the board, as it fetched it: cached and broadcast (only when it
 *  differs from what the offices have). Nothing is sent back. */
export function replaceTasks(broadcast: Broadcast, tasks: Task[], force = false): boolean {
  if (!force && JSON.stringify(tasks) === JSON.stringify(getTasks())) return false;
  tasksFile.set(tasks);
  broadcast({ ...tasksLoadedMessage() });
  return true;
}

/** tasks.json. Absent means an empty board. */
const tasksFile = cachedJsonFile<Task[]>({
  fileName: TASKS_FILE_NAME,
  label: 'tasks',
  parse: parseTasks,
  fallback: () => [],
});

/** Every task, oldest first. */
export function getTasks(): readonly Task[] {
  return tasksFile.get();
}

export function tasksLoadedMessage(): TasksLoaded {
  const linear = remote?.describe() ?? null;
  return { type: 'tasksLoaded', tasks: [...getTasks()], ...(linear ? { linear } : {}) };
}

/**
 * Apply `change` to the board: it gets a copy of the tasks and returns the new list, or null
 * for "nothing to do". Written, cached, then broadcast. False when nothing changed or the
 * write failed (logged; the board on disk and in every office stays as it was).
 */
export function changeTasks(
  broadcast: Broadcast,
  change: (tasks: Task[]) => Task[] | null,
): boolean {
  const before = getTasks();
  const next = change(before.map((t) => ({ ...t })));
  if (!next) return false;
  if (!remote) {
    try {
      writeJsonAtomic(tasksFile.path(), next);
    } catch (err) {
      console.error('[Pixel Agents] Failed to write tasks:', err);
      return false;
    }
  }
  tasksFile.set(next);
  broadcast({ ...tasksLoadedMessage() });
  remote?.push(before, next);
  return true;
}

/** A loose string, trimmed and cut to `max`; undefined when it is not a string. */
function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' ? value.trim().slice(0, max) : undefined;
}

/** The new task a loose `{ title, details?, role? }` describes, or null without a title. */
export function newTask(input: unknown, now = Date.now()): Task | null {
  if (!isRecord(input)) return null;
  const title = text(input.title, MAX_TASK_TITLE_LENGTH);
  if (!title) return null;
  const task: Task = {
    id: newLocalId('t', 6),
    title,
    details: text(input.details, MAX_TASK_DETAILS_LENGTH) ?? '',
    state: 'todo',
    createdAt: now,
    updatedAt: now,
  };
  const role = text(input.role, MAX_ROLE_LENGTH);
  if (role) task.role = role;
  return task;
}

/** Put a new task on tasks.json's board. The task, or null when it is not one or the board
 *  is full. (A remote board creates its tasks itself: createTask.) */
export function addTask(broadcast: Broadcast, input: unknown): Task | null {
  if (remote) return null;
  const task = newTask(input);
  if (!task) return null;
  const added = changeTasks(broadcast, (tasks) =>
    tasks.length >= MAX_TASKS ? null : [...tasks, task],
  );
  return added ? task : null;
}

/** Put a new task on the board, wherever it lives: on a remote board it is created there and
 *  shows up with its next refresh. The task, or null when it is not one or was refused. */
export async function createTask(broadcast: Broadcast, input: unknown): Promise<Task | null> {
  if (!remote) return addTask(broadcast, input);
  const task = newTask(input);
  if (!task || getTasks().length >= MAX_TASKS) return null;
  return remote.create({
    title: task.title,
    details: task.details,
    ...(task.role ? { role: task.role } : {}),
  });
}

/**
 * Change one task. `patch` may carry a title, details, a role (empty = any) and a state.
 * To do frees it (its agent no longer works it); `agentId` is set only by the dispatcher.
 */
export function updateTask(
  broadcast: Broadcast,
  id: string,
  patch: {
    title?: unknown;
    details?: unknown;
    role?: unknown;
    state?: unknown;
    agentId?: number;
  },
  now = Date.now(),
): boolean {
  return changeTasks(broadcast, (tasks) => {
    const task = tasks.find((t) => t.id === id);
    if (!task) return null;
    const title = text(patch.title, MAX_TASK_TITLE_LENGTH);
    if (title) task.title = title;
    const details = text(patch.details, MAX_TASK_DETAILS_LENGTH);
    if (details !== undefined) task.details = details;
    const role = text(patch.role, MAX_ROLE_LENGTH);
    if (role !== undefined) {
      if (role) task.role = role;
      else delete task.role;
    }
    if ((TASK_STATES as readonly unknown[]).includes(patch.state)) {
      task.state = patch.state as TaskState;
    }
    if (patch.agentId !== undefined) task.agentId = patch.agentId;
    if (task.state === 'todo' || task.state === 'done') {
      if (task.state === 'todo') delete task.agentId;
    }
    task.updatedAt = now;
    return tasks;
  });
}

/** Take a task off the board (on a remote board: there too). */
export function removeTask(broadcast: Broadcast, id: string): boolean {
  if (remote && getTasks().some((t) => t.id === id)) void remote.remove(id);
  return changeTasks(broadcast, (tasks) =>
    tasks.some((t) => t.id === id) ? tasks.filter((t) => t.id !== id) : null,
  );
}

/**
 * The board's client messages (addTask, updateTask, removeTask), shared by both surfaces.
 * True when `msg` was one of them. A refused change answers nothing: the office redraws
 * only from tasksLoaded, so it still shows the board as it is.
 */
export function handleTaskClientMessage(
  msg: Record<string, unknown>,
  broadcast: Broadcast,
): boolean {
  switch (msg.type) {
    case 'addTask':
      void createTask(broadcast, msg).catch((err: unknown) =>
        console.error('[Pixel Agents] Failed to add a task:', err),
      );
      return true;
    case 'updateTask':
      if (typeof msg.id === 'string') updateTask(broadcast, msg.id, msg);
      return true;
    case 'removeTask':
      if (typeof msg.id === 'string') removeTask(broadcast, msg.id);
      return true;
    default:
      return false;
  }
}

/** Follow tasks.json when another process (the other surface, a hand edit) changes it. A
 *  remote board never reads it. */
export function watchTasks(broadcast: Broadcast): JsonFileWatcher {
  return watchJsonFile(tasksFile.path(), 'tasks', (value) => {
    if (remote) return;
    const tasks = parseTasks(value);
    if (!tasks) return;
    tasksFile.set(tasks);
    broadcast({ ...tasksLoadedMessage() });
  });
}

// ── The agent's own ticket (the task command's ticket and comment) ──

/** The task agent `agentId` works: the one it is on (Doing, Waiting), else the one it
 *  finished last. */
export function agentTask(agentId: number): Task | undefined {
  const mine = getTasks().filter((t) => t.agentId === agentId);
  const current = mine.filter((t) => t.state === 'doing' || t.state === 'waiting');
  const pool = current.length > 0 ? current : mine;
  return pool.reduce<Task | undefined>(
    (a, b) => (!a || b.updatedAt > a.updatedAt ? b : a),
    undefined,
  );
}

/** Agent `agentId`'s ticket with its comments (fresh from the remote board when there is
 *  one), or null when it works none. */
export async function agentTicket(agentId: number): Promise<TicketView | null> {
  const task = agentTask(agentId);
  if (!task) return null;
  if (!remote) return { task, comments: [] };
  return (await remote.ticket(task.id)) ?? { task, comments: [] };
}

/** Add a comment by agent `agentId` to its ticket: the ticket and the comment's link, or why
 *  not. */
export async function commentOnAgentTask(
  agentId: number,
  body: unknown,
): Promise<{ ok: true; task: Task; url?: string } | { ok: false; status: number; error: string }> {
  const text = typeof body === 'string' ? body.trim() : '';
  if (!text) return { ok: false, status: 400, error: 'the comment is empty' };
  if (text.length > MAX_TASK_COMMENT_LENGTH) {
    return {
      ok: false,
      status: 400,
      error: `a comment takes ${MAX_TASK_COMMENT_LENGTH} characters at most`,
    };
  }
  const task = agentTask(agentId);
  if (!task) return { ok: false, status: 404, error: `agent ${agentId} works no task` };
  if (!remote) {
    return { ok: false, status: 409, error: 'comments need the task board in Linear' };
  }
  const url = await remote.comment(task.id, text, agentId);
  if (url === null)
    return { ok: false, status: 502, error: `Linear did not take the comment on ${task.id}` };
  return { ok: true, task, ...(url ? { url } : {}) };
}
