import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Task } from '../../core/src/messages.js';
import {
  nextTaskFor,
  normalizeRole,
  parseTasks,
  roleTakes,
  taskOf,
  taskPrompt,
} from '../../core/src/tasks.js';
import { claudeProvider } from '../src/providers/index.js';
import {
  addTask,
  changeTasks,
  getTasks,
  handleTaskClientMessage,
  removeTask,
  updateTask,
} from '../src/taskBoard/taskBoard.js';
import { taskWriterBrief } from '../src/taskBoard/taskWriter.js';

const task = (over: Partial<Task>): Task => ({
  id: 't1',
  title: 'Write the intro',
  details: '',
  state: 'todo',
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const tasksFile = () => path.join(os.homedir(), '.pixel-agents', 'tasks.json');

describe('task rules (core/src/tasks.ts)', () => {
  it('compares roles loosely, and an agent without one never takes a task', () => {
    expect(normalizeRole('  Front   End ')).toBe('front end');
    expect(roleTakes('Frontend', 'frontend')).toBe(true);
    expect(roleTakes('frontend', undefined)).toBe(true); // a task for any role
    expect(roleTakes('frontend', 'reviewer')).toBe(false);
    expect(roleTakes(undefined, undefined)).toBe(false);
    expect(roleTakes('  ', 'frontend')).toBe(false);
  });

  it('hands out the oldest To do task the role takes', () => {
    const tasks = [
      task({ id: 'a', createdAt: 3, role: 'frontend' }),
      task({ id: 'b', createdAt: 2, role: 'reviewer' }),
      task({ id: 'c', createdAt: 1, state: 'doing', agentId: 4, role: 'frontend' }),
      task({ id: 'd', createdAt: 5 }),
    ];
    expect(nextTaskFor(tasks, 'frontend')?.id).toBe('a');
    expect(nextTaskFor(tasks, 'reviewer')?.id).toBe('b');
    expect(nextTaskFor(tasks, 'designer')?.id).toBe('d');
    expect(nextTaskFor(tasks, undefined)).toBeNull();
    expect(taskOf(tasks, 4)?.id).toBe('c');
  });

  it('keeps the good tasks of a damaged file, and frees a working task with no agent', () => {
    const parsed = parseTasks([
      task({ id: 'ok' }),
      { id: 'no title', state: 'todo', createdAt: 1, updatedAt: 1 },
      task({ id: 'ok' }), // a duplicate id
      { ...task({ id: 'bad-state' }), state: 'lost' },
      task({ id: 'orphan', state: 'doing' }),
    ]);
    expect(parsed?.map((t) => [t.id, t.state])).toEqual([
      ['ok', 'todo'],
      ['orphan', 'todo'],
    ]);
    expect(parseTasks({ tasks: [] })).toBeNull();
  });

  it('writes the prompt an agent is handed', () => {
    const prompt = taskPrompt(task({ title: 'Fix the login', details: 'On the phone layout.' }));
    expect(prompt).toContain('Task from the Pixel Agents board: Fix the login');
    expect(prompt).toContain('On the phone layout.');
  });
});

describe('the board (server/src/taskBoard/taskBoard.ts)', () => {
  beforeEach(() => {
    changeTasks(
      () => {},
      () => [],
    );
  });

  it('adds, edits, moves and removes tasks, writing the file and broadcasting the board', () => {
    const broadcast = vi.fn();
    const added = addTask(broadcast, { title: '  Ship it  ', details: 'Tonight', role: 'ops' });
    expect(added).toMatchObject({
      title: 'Ship it',
      details: 'Tonight',
      role: 'ops',
      state: 'todo',
    });
    expect(broadcast).toHaveBeenLastCalledWith({ type: 'tasksLoaded', tasks: [added] });
    expect(JSON.parse(fs.readFileSync(tasksFile(), 'utf-8'))).toEqual([added]);

    const id = added!.id;
    expect(updateTask(broadcast, id, { role: '', state: 'doing', agentId: 3 })).toBe(true);
    expect(getTasks()[0]).toMatchObject({ state: 'doing', agentId: 3 });
    expect(getTasks()[0].role).toBeUndefined();

    // Back to To do frees it.
    updateTask(broadcast, id, { state: 'todo' });
    expect(getTasks()[0].agentId).toBeUndefined();

    expect(removeTask(broadcast, id)).toBe(true);
    expect(getTasks()).toEqual([]);
    expect(removeTask(broadcast, id)).toBe(false);
  });

  it('refuses a task without a title', () => {
    const broadcast = vi.fn();
    expect(addTask(broadcast, { title: '   ' })).toBeNull();
    expect(addTask(broadcast, 'nope')).toBeNull();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('answers the office messages, and only those', () => {
    const broadcast = vi.fn();
    expect(handleTaskClientMessage({ type: 'addTask', title: 'A' }, broadcast)).toBe(true);
    const id = getTasks()[0].id;
    expect(handleTaskClientMessage({ type: 'updateTask', id, state: 'done' }, broadcast)).toBe(
      true,
    );
    expect(getTasks()[0].state).toBe('done');
    expect(handleTaskClientMessage({ type: 'removeTask', id }, broadcast)).toBe(true);
    expect(getTasks()).toEqual([]);
    expect(handleTaskClientMessage({ type: 'saveLayout' }, broadcast)).toBe(false);
  });
});

describe('the task writer and task launches (Claude provider)', () => {
  it('briefs the writer and lets it run only the task command', () => {
    const brief = taskWriterBrief('/opt/pixel-agents');
    expect(brief.instructions).toContain('task board');
    expect(brief.allowedCommands).toEqual([
      'node "/opt/pixel-agents/dist/hooks/pixel-agents-task.js"',
    ]);
    const { args } = claudeProvider.buildLaunchCommand!('s-1', '/work', { brief });
    expect(args.slice(0, 2)).toEqual(['--session-id', 's-1']);
    expect(args).toContain('--append-system-prompt');
    expect(args.slice(-2)).toEqual([
      '--allowedTools',
      'Bash(node "/opt/pixel-agents/dist/hooks/pixel-agents-task.js":*)',
    ]);
  });

  it('starts a session on its task: the prompt comes before any tool list', () => {
    const { args } = claudeProvider.buildLaunchCommand!('s-2', '/work', {
      prompt: 'Task from the Pixel Agents board: Ship it',
    });
    expect(args).toEqual(['--session-id', 's-2', 'Task from the Pixel Agents board: Ship it']);
  });
});
