/**
 * The task board's tasks as the server last sent them (tasksLoaded), outside React like
 * usage/usageStore.ts: the board and the office read the same list (useTasks). The server
 * owns the board; the office never edits this list itself, it asks (addTask, updateTask,
 * removeTask) and redraws from the answer, so every office shows the same board.
 */

import { useSyncExternalStore } from 'react';

import { isRecord } from '../../../core/src/isRecord.js';
import type { LinearBoard, QuickTask, Task } from '../../../core/src/messages.js';
import { isWebUrl, parseQuickTasks, parseTasks } from '../../../core/src/tasks.js';

let tasks: readonly Task[] = [];
/** The Linear team the board lives in, when it does. */
let linear: LinearBoard | null = null;
let quickTasks: readonly QuickTask[] = [];
const listeners = new Set<() => void>();

/** Take a task board message (useExtensionMessages): the board or its quick tasks.
 *  Returns whether it was one. */
export function handleTaskMessage(msg: {
  type?: unknown;
  tasks?: unknown;
  quickTasks?: unknown;
  linear?: unknown;
}): boolean {
  if (msg.type === 'tasksLoaded') {
    const next = parseTasks(msg.tasks);
    if (next) tasks = next;
    linear = parseLinearBoard(msg.linear);
  } else if (msg.type === 'quickTasksLoaded') {
    const next = parseQuickTasks(msg.quickTasks);
    if (next) quickTasks = next;
  } else {
    return false;
  }
  for (const listener of listeners) listener();
  return true;
}

function subscribeTasks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const currentTasks = (): readonly Task[] => tasks;

/** Every task, oldest first; re-renders on every tasksLoaded. */
export function useTasks(): readonly Task[] {
  return useSyncExternalStore(subscribeTasks, currentTasks);
}

/** The Linear team a tasksLoaded names, or null (a board of tasks.json). */
function parseLinearBoard(value: unknown): LinearBoard | null {
  if (!isRecord(value) || typeof value.team !== 'string' || !value.team) return null;
  const url = typeof value.url === 'string' && isWebUrl(value.url) ? value.url : undefined;
  return url ? { team: value.team, url } : { team: value.team };
}

const currentLinear = (): LinearBoard | null => linear;

/** The Linear team the board lives in, or null when it is the office's own. */
export function useLinearBoard(): LinearBoard | null {
  return useSyncExternalStore(subscribeTasks, currentLinear);
}

const currentQuickTasks = (): readonly QuickTask[] => quickTasks;

/** The board's quick tasks, in the order they were set up. */
export function useQuickTasks(): readonly QuickTask[] {
  return useSyncExternalStore(subscribeTasks, currentQuickTasks);
}
