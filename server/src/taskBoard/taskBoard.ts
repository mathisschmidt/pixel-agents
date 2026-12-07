/**
 * The task board's tasks: ~/.pixel-agents/tasks.json, shared by every office on the host
 * (both surfaces, several of either) and hand-editable. The ONE owner of the file: every
 * change goes through changeTasks, which writes it and broadcasts the whole board, so every
 * office, and the TaskDispatcher listening to the same broadcasts, follows.
 */

import { isRecord } from '../../../core/src/isRecord.js';
import { newLocalId } from '../../../core/src/localId.js';
import type { Task, TasksLoaded, TaskState } from '../../../core/src/messages.js';
import {
  MAX_ROLE_LENGTH,
  MAX_TASK_DETAILS_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  MAX_TASKS,
  parseTasks,
  TASK_STATES,
} from '../../../core/src/tasks.js';
import { TASKS_FILE_NAME } from '../constants.js';
import {
  cachedJsonFile,
  type JsonFileWatcher,
  watchJsonFile,
  writeJsonAtomic,
} from '../jsonFileWatcher.js';

type Broadcast = (message: Record<string, unknown>) => void;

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
  return { type: 'tasksLoaded', tasks: [...getTasks()] };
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
  const next = change(getTasks().map((t) => ({ ...t })));
  if (!next) return false;
  try {
    writeJsonAtomic(tasksFile.path(), next);
  } catch (err) {
    console.error('[Pixel Agents] Failed to write tasks:', err);
    return false;
  }
  tasksFile.set(next);
  broadcast({ ...tasksLoadedMessage() });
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

/** Put a new task on the board. The task, or null when it is not one or the board is full. */
export function addTask(broadcast: Broadcast, input: unknown): Task | null {
  const task = newTask(input);
  if (!task) return null;
  const added = changeTasks(broadcast, (tasks) =>
    tasks.length >= MAX_TASKS ? null : [...tasks, task],
  );
  return added ? task : null;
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

/** Take a task off the board. */
export function removeTask(broadcast: Broadcast, id: string): boolean {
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
      addTask(broadcast, msg);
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

/** Follow tasks.json when another process (the other surface, a hand edit) changes it. */
export function watchTasks(broadcast: Broadcast): JsonFileWatcher {
  return watchJsonFile(tasksFile.path(), 'tasks', (value) => {
    const tasks = parseTasks(value);
    if (!tasks) return;
    tasksFile.set(tasks);
    broadcast({ ...tasksLoadedMessage() });
  });
}
