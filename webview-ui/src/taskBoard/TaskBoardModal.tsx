/**
 * The task board, opened by pressing a task board in the office. Four columns (To do, Doing,
 * Waiting for you, Done), a form to put a task up for a role, the quick tasks (tasks set up
 * once, put on the board with one press) and, where the office has terminals, the task
 * writer: a Claude agent that turns what you say into tasks.
 *
 * Nothing here changes the board itself: every action is a message (addTask, updateTask,
 * removeTask, launchTaskWriter) and the board redraws from the server's tasksLoaded, so every
 * office shows the same board.
 */

import { type FormEvent, useMemo, useState } from 'react';

import type { QuickTask, Task, TaskState } from '../../../core/src/messages.js';
import {
  MAX_QUICK_TASK_LABEL_LENGTH,
  MAX_TASK_DETAILS_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  normalizeRole,
} from '../../../core/src/tasks.js';
import { useCast } from '../characters/castStore.js';
import { CharacterMugShot } from '../components/CharacterMugShot.js';
import { Button } from '../components/ui/Button.js';
import { Modal } from '../components/ui/Modal.js';
import { PixelIcon } from '../components/ui/PixelIcon.js';
import { TASK_COLUMNS, TASK_STATE_COLORS } from '../constants.js';
import { transport } from '../transport/index.js';
import { useQuickTasks, useTasks } from './taskStore.js';

/** What the board shows of an agent working a task. */
export interface TaskAgent {
  palette: number;
  repeat: number;
  label: string;
}

interface TaskBoardModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** A read-only office shows the board but changes nothing. */
  readOnly: boolean;
  /** The office can launch the task writer (standalone, with a terminal). */
  canLaunchWriter: boolean;
  /** Launch the task writer (its terminal opens like any launch's). */
  onLaunchWriter: () => void;
  /** The agent with this id, as the board draws it; undefined when it's not in the office. */
  agentOf: (agentId: number) => TaskAgent | undefined;
}

const FIELD = 'text-sm py-2 px-4 bg-bg border-2 border-border rounded-none text-text';

export function TaskBoardModal({
  isOpen,
  onClose,
  readOnly,
  canLaunchWriter,
  onLaunchWriter,
  agentOf,
}: TaskBoardModalProps) {
  const tasks = useTasks();
  const quickTasks = useQuickTasks();
  const cast = useCast();
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [role, setRole] = useState('');
  // A quick task: its button's label; the one being edited in the form, if any.
  const [label, setLabel] = useState('');
  const [editing, setEditing] = useState<QuickTask | null>(null);
  const [editQuick, setEditQuick] = useState(false);

  // The roles the cast has, one spelling each: what a task can be put up for.
  const roles = useMemo(() => {
    const byKey = new Map<string, string>();
    for (const profile of cast.profiles) {
      const key = normalizeRole(profile.role);
      if (key && !byKey.has(key)) byKey.set(key, profile.role!.trim());
    }
    return [...byKey.values()];
  }, [cast.profiles]);

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    transport.send({
      type: 'addTask',
      title: title.trim(),
      details: details.trim() || undefined,
      role: role || undefined,
    });
    setTitle('');
    setDetails('');
  };

  const clearForm = () => {
    setTitle('');
    setDetails('');
    setLabel('');
    setEditing(null);
  };

  /** The form as a quick task: a new one, or the one being edited. */
  const saveQuick = () => {
    if (!title.trim()) return;
    transport.send({
      type: 'saveQuickTask',
      quickTask: {
        id: editing?.id ?? '',
        label: label.trim() || title.trim(),
        title: title.trim(),
        details: details.trim(),
        ...(role ? { role } : {}),
      },
    });
    clearForm();
  };

  /** Put a quick task on the board. */
  const addQuick = (quick: QuickTask) =>
    transport.send({
      type: 'addTask',
      title: quick.title,
      details: quick.details || undefined,
      role: quick.role,
    });

  /** Load a quick task into the form, to change it. */
  const editQuickTask = (quick: QuickTask) => {
    setEditing(quick);
    setTitle(quick.title);
    setDetails(quick.details);
    setRole(quick.role && roles.includes(quick.role) ? quick.role : '');
    setLabel(quick.label);
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Task board" className="w-[min(1100px,100%)]">
      <div data-testid="task-board" className="flex flex-col gap-10 px-10 pb-6">
        <p className="text-sm text-text-muted">
          An agent whose character has a task's role picks it up once it is done with its turn, and
          a role nobody in the office has gets an agent. Give characters a role in the Characters
          view.
        </p>

        {!readOnly && (
          <QuickTaskBar
            quickTasks={quickTasks}
            editing={editQuick}
            onToggleEditing={() => setEditQuick((v) => !v)}
            onAdd={addQuick}
            onEdit={editQuickTask}
            onRemove={(quick) => {
              if (editing?.id === quick.id) clearForm();
              transport.send({ type: 'removeQuickTask', id: quick.id });
            }}
          />
        )}

        {!readOnly && (
          <form
            onSubmit={add}
            aria-label="New task"
            className="flex flex-col gap-4 p-6 border-2 border-border bg-bg-dark"
          >
            <div className="flex flex-wrap gap-4">
              <input
                type="text"
                value={title}
                placeholder="What needs doing?"
                aria-label="Title"
                maxLength={MAX_TASK_TITLE_LENGTH}
                onChange={(e) => setTitle(e.target.value)}
                className={`${FIELD} flex-1 min-w-[min(240px,100%)]`}
              />
              <select
                value={role}
                aria-label="Role"
                onChange={(e) => setRole(e.target.value)}
                className={FIELD}
              >
                <option value="">Any role</option>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
            <textarea
              value={details}
              placeholder="Details: what to do, where, what should come back (optional)"
              aria-label="Details"
              rows={2}
              maxLength={MAX_TASK_DETAILS_LENGTH}
              onChange={(e) => setDetails(e.target.value)}
              className={`${FIELD} resize-y`}
            />
            <div className="flex flex-wrap items-center gap-6">
              <Button type="submit" variant="accent" size="md" disabled={!title.trim()} icon="plus">
                Add to the board
              </Button>
              {canLaunchWriter && (
                <Button
                  type="button"
                  size="md"
                  icon="terminal"
                  title="Launch a Claude agent that turns what you tell it into tasks on this board"
                  onClick={onLaunchWriter}
                >
                  Write tasks with Claude
                </Button>
              )}
              {roles.length === 0 && (
                <span className="text-xs text-text-muted">
                  No character has a role yet: give one in the Characters view.
                </span>
              )}
            </div>
            <div
              className="flex flex-wrap items-center gap-4 pt-4 border-t border-border"
              aria-label="Quick task"
            >
              <input
                type="text"
                value={label}
                placeholder={editing ? 'Button label' : 'Button label (optional)'}
                aria-label="Quick task label"
                maxLength={MAX_QUICK_TASK_LABEL_LENGTH}
                onChange={(e) => setLabel(e.target.value)}
                className={`${FIELD} w-[min(220px,100%)]`}
              />
              <Button
                type="button"
                size="md"
                icon="save"
                disabled={!title.trim()}
                title="Keep this task as a button above the board, to add it again with one press"
                onClick={saveQuick}
              >
                {editing ? 'Save quick task' : 'Save as quick task'}
              </Button>
              {editing && (
                <Button type="button" size="md" variant="ghost" onClick={clearForm}>
                  Cancel
                </Button>
              )}
            </div>
          </form>
        )}

        <div className="grid gap-6 [grid-template-columns:repeat(auto-fit,minmax(200px,1fr))]">
          {TASK_COLUMNS.map((column) => (
            <TaskColumn
              key={column.state}
              state={column.state}
              label={column.label}
              tasks={tasks.filter((t) => t.state === column.state)}
              readOnly={readOnly}
              agentOf={agentOf}
            />
          ))}
        </div>
      </div>
    </Modal>
  );
}

function TaskColumn({
  state,
  label,
  tasks,
  readOnly,
  agentOf,
}: {
  state: TaskState;
  label: string;
  tasks: Task[];
  readOnly: boolean;
  agentOf: (agentId: number) => TaskAgent | undefined;
}) {
  // Done: the newest on top; elsewhere the oldest first, the order agents take them in.
  const shown = state === 'done' ? [...tasks].reverse() : tasks;
  return (
    <section
      aria-label={label}
      data-testid={`task-column-${state}`}
      className="flex flex-col gap-4 p-4 bg-bg-dark border-2 border-border min-h-80"
    >
      <header className="flex items-center gap-4 text-sm">
        <span className="inline-block w-8 h-8" style={{ background: TASK_STATE_COLORS[state] }} />
        <span className="text-text">{label}</span>
        <span className="ml-auto text-text-muted">{tasks.length}</span>
      </header>
      {shown.length === 0 && <span className="text-xs text-text-muted">Nothing here</span>}
      {shown.map((task) => (
        <TaskCard key={task.id} task={task} readOnly={readOnly} agentOf={agentOf} />
      ))}
    </section>
  );
}

function TaskCard({
  task,
  readOnly,
  agentOf,
}: {
  task: Task;
  readOnly: boolean;
  agentOf: (agentId: number) => TaskAgent | undefined;
}) {
  const agent = task.agentId !== undefined ? agentOf(task.agentId) : undefined;
  const move = (state: TaskState) => transport.send({ type: 'updateTask', id: task.id, state });
  return (
    <article
      aria-label={task.title}
      className="flex flex-col gap-3 p-4 bg-bg border-2 border-border shadow-pixel"
      style={{ borderLeftColor: TASK_STATE_COLORS[task.state] }}
    >
      <span className="text-sm text-text break-words">{task.title}</span>
      {task.details && (
        <span className="text-xs text-text-muted break-words line-clamp-3" title={task.details}>
          {task.details}
        </span>
      )}
      <div className="flex flex-wrap items-center gap-4 text-xs text-text-muted">
        <span className="px-3 border border-border">{task.role || 'any role'}</span>
        {agent && (
          <span className="inline-flex items-center gap-3" title={agent.label}>
            <CharacterMugShot palette={agent.palette} repeat={agent.repeat} zoom={1} />
            {agent.label}
          </span>
        )}
      </div>
      {!readOnly && (
        <div className="flex gap-2 justify-end">
          {task.state !== 'todo' && (
            <Button size="sm" variant="ghost" title="Back to To do" onClick={() => move('todo')}>
              To do
            </Button>
          )}
          {task.state !== 'done' && (
            <Button size="sm" variant="ghost" title="Mark it done" onClick={() => move('done')}>
              <PixelIcon name="check" />
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            title="Take it off the board"
            onClick={() => transport.send({ type: 'removeTask', id: task.id })}
          >
            <PixelIcon name="close" />
          </Button>
        </div>
      )}
    </article>
  );
}

/** The quick tasks: one button each, a press puts that task on the board. Editing shows
 *  each one's pencil (into the form) and ×. */
function QuickTaskBar({
  quickTasks,
  editing,
  onToggleEditing,
  onAdd,
  onEdit,
  onRemove,
}: {
  quickTasks: readonly QuickTask[];
  editing: boolean;
  onToggleEditing: () => void;
  onAdd: (quick: QuickTask) => void;
  onEdit: (quick: QuickTask) => void;
  onRemove: (quick: QuickTask) => void;
}) {
  return (
    <section aria-label="Quick tasks" className="flex flex-wrap items-center gap-4">
      <span className="text-sm text-text-muted">Quick tasks</span>
      {quickTasks.length === 0 && (
        <span className="text-xs text-text-muted">
          None yet: fill in a task below and save it as a quick task.
        </span>
      )}
      {quickTasks.map((quick) => (
        <span key={quick.id} className="inline-flex items-stretch" data-testid="quick-task">
          <Button
            size="sm"
            icon="plus"
            title={`Add “${quick.title}”${quick.role ? ` for ${quick.role}` : ''} to To do`}
            onClick={() => onAdd(quick)}
          >
            {quick.label}
          </Button>
          {editing && (
            <>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Edit ${quick.label}`}
                onClick={() => onEdit(quick)}
              >
                <PixelIcon name="pencil" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Delete ${quick.label}`}
                onClick={() => onRemove(quick)}
              >
                <PixelIcon name="close" />
              </Button>
            </>
          )}
        </span>
      ))}
      {quickTasks.length > 0 && (
        <Button
          size="sm"
          variant={editing ? 'active' : 'ghost'}
          aria-pressed={editing}
          onClick={onToggleEditing}
        >
          {editing ? 'Done' : 'Edit'}
        </Button>
      )}
    </section>
  );
}
