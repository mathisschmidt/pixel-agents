/**
 * The task board's quick tasks: tasks set up once (a label, a title, details, a role) and put
 * on the board with one press of their button. ~/.pixel-agents/quick-tasks.json, shared by
 * every office on the host; the ONE owner of the file: every change writes it and broadcasts
 * the whole `quickTasksLoaded`. Pressing one is an ordinary addTask from the office.
 */

import { newLocalId } from '../../../core/src/localId.js';
import type { QuickTask, QuickTasksLoaded } from '../../../core/src/messages.js';
import { MAX_QUICK_TASKS, parseQuickTasks, quickTaskFrom } from '../../../core/src/tasks.js';
import { QUICK_TASKS_FILE_NAME } from '../constants.js';
import { cachedJsonFile, writeJsonAtomic } from '../jsonFileWatcher.js';

type Broadcast = (message: Record<string, unknown>) => void;

/** quick-tasks.json. Absent means none yet. */
const quickTasksFile = cachedJsonFile<QuickTask[]>({
  fileName: QUICK_TASKS_FILE_NAME,
  label: 'quick tasks',
  parse: parseQuickTasks,
  fallback: () => [],
});

export function getQuickTasks(): readonly QuickTask[] {
  return quickTasksFile.get();
}

export function quickTasksLoadedMessage(): QuickTasksLoaded {
  return { type: 'quickTasksLoaded', quickTasks: [...getQuickTasks()] };
}

function write(next: QuickTask[]): boolean {
  try {
    writeJsonAtomic(quickTasksFile.path(), next);
  } catch (err) {
    console.error('[Pixel Agents] Failed to write quick tasks:', err);
    return false;
  }
  quickTasksFile.set(next);
  return true;
}

/** Add a quick task (no id, or an id none has), or replace the one with its id. */
export function saveQuickTask(input: unknown): QuickTask | null {
  const quick = quickTaskFrom(input, () => newLocalId('q', 6));
  if (!quick) return null;
  const list = [...getQuickTasks()];
  const at = list.findIndex((q) => q.id === quick.id);
  if (at >= 0) list[at] = quick;
  else if (list.length < MAX_QUICK_TASKS) list.push(quick);
  else return null;
  return write(list) ? quick : null;
}

export function removeQuickTask(id: string): boolean {
  const list = getQuickTasks().filter((q) => q.id !== id);
  return list.length !== getQuickTasks().length && write(list);
}

/** The office's quick task messages. Every one is answered with the list as it now is. */
export function handleQuickTaskClientMessage(
  msg: Record<string, unknown>,
  broadcast: Broadcast,
): boolean {
  if (msg.type === 'saveQuickTask') saveQuickTask(msg.quickTask);
  else if (msg.type === 'removeQuickTask' && typeof msg.id === 'string') removeQuickTask(msg.id);
  else return false;
  broadcast({ ...quickTasksLoadedMessage() });
  return true;
}
