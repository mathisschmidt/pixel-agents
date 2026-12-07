/**
 * The task board's tasks as the server last sent them (tasksLoaded), outside React like
 * usage/usageStore.ts: the board and the office read the same list (useTasks). The server
 * owns the board; the office never edits this list itself, it asks (addTask, updateTask,
 * removeTask) and redraws from the answer, so every office shows the same board.
 */

import { useSyncExternalStore } from 'react';

import type { Task } from '../../../core/src/messages.js';
import { parseTasks } from '../../../core/src/tasks.js';

let tasks: readonly Task[] = [];
const listeners = new Set<() => void>();

/** Take a task board message (useExtensionMessages). Returns whether it was one. */
export function handleTaskMessage(msg: { type?: unknown; tasks?: unknown }): boolean {
  if (msg.type !== 'tasksLoaded') return false;
  const next = parseTasks(msg.tasks);
  if (next) {
    tasks = next;
    for (const listener of listeners) listener();
  }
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
