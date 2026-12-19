/**
 * The task board, opened by pressing a task board in the office. Four columns (To do, Doing,
 * Waiting for you, Done), a form to put a task up for a role, the quick tasks (tasks set up
 * once, put on the board with one press) and, where the office has terminals, the task
 * writer: a Claude agent that turns what you say into tasks.
 *
 * Nothing here changes the board itself: every action is a message (addTask, updateTask,
 * removeTask, launchTaskWriter) and the board redraws from the server's tasksLoaded, so every
 * office shows the same board.
 *
 * When the board lives in Linear (tasksLoaded names the team), it is a simple view of the
 * team instead (LinearBoardView): the tickets, each opening in Linear, and one line to add one.
 */

import { type FormEvent, useEffect, useMemo, useState } from 'react';

import type { QuickTask, Task, TaskState } from '../../../core/src/messages.js';
import {
  cleanRoles,
  MAX_QUICK_TASK_LABEL_LENGTH,
  MAX_TASK_DETAILS_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  normalizeRole,
  taskNeeds,
} from '../../../core/src/tasks.js';
import { useCast } from '../characters/castStore.js';
import { ArmedButton } from '../characters/ui/ArmedButton.js';
import { CharacterMugShot } from '../components/CharacterMugShot.js';
import { Button } from '../components/ui/Button.js';
import { Modal } from '../components/ui/Modal.js';
import { PixelIcon } from '../components/ui/PixelIcon.js';
import { PixelText } from '../components/ui/PixelText.js';
import { TASK_COLUMNS, TASK_STATE_COLORS } from '../constants.js';
import { timeAgo } from '../conversations/timeAgo.js';
import { transport } from '../transport/index.js';
import { LinearBoardView } from './LinearBoardView.js';
import { useLinearBoard, useQuickTasks, useTasks } from './taskStore.js';

/** The room a task board stands in (a layout Area) and its role: the board is that room's. */
export interface TaskBoardRoom {
  name: string;
  role?: string;
}

/** What the board shows of an agent working a task. */
export interface TaskAgent {
  palette: number;
  repeat: number;
  label: string;
}

interface TaskBoardModalProps {
  isOpen: boolean;
  /** The room of the board pressed: its new tasks go to the room's role, and it shows that
   *  role's tasks. Null: the office's board, every task. */
  room?: TaskBoardRoom | null;
  onClose: () => void;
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
  room = null,
  onClose,
  canLaunchWriter,
  onLaunchWriter,
  agentOf,
}: TaskBoardModalProps) {
  const tasks = useTasks();
  const linear = useLinearBoard();
  const quickTasks = useQuickTasks();
  const cast = useCast();
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [role, setRole] = useState('');
  // A quick task: its button's label; the one being edited in the form, if any.
  const [label, setLabel] = useState('');
  const [editing, setEditing] = useState<QuickTask | null>(null);
  const [editQuick, setEditQuick] = useState(false);
  // The task opened to read and change (its id), shown in place of the columns.
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const openTask = openTaskId ? tasks.find((t) => t.id === openTaskId) : undefined;
  // A room's board: its role preset and its tasks shown first; the filter ('' = every task) can
  // then be switched to any role or to all.
  const roomRole = room?.role?.trim() ?? '';
  const [filter, setFilter] = useState('');
  useEffect(() => {
    if (!isOpen) return;
    setRole(roomRole);
    setFilter(roomRole);
    setOpenTaskId(null);
  }, [isOpen, room, roomRole]);
  const shownTasks = filter
    ? tasks.filter((t) => taskNeeds(t).includes(normalizeRole(filter)))
    : tasks;

  // The roles the cast has, one spelling each: what a task can be put up for.
  const roles = useMemo(() => {
    const byKey = new Map<string, string>();
    for (const profile of cast.profiles) {
      for (const role of cleanRoles(profile.roles)) {
        const key = normalizeRole(role);
        if (!byKey.has(key)) byKey.set(key, role);
      }
    }
    const key = normalizeRole(room?.role);
    if (key && !byKey.has(key)) byKey.set(key, room!.role!.trim());
    return [...byKey.values()];
  }, [cast.profiles, room]);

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
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`${room ? `Task board · ${room.name}` : 'Task board'}${linear ? ` · Linear ${linear.team}` : ''}`}
      className="w-[min(1100px,100%)]"
    >
      <div data-testid="task-board" className="flex flex-col gap-10 px-10 pb-6">
        {!linear && (
          <p className="text-sm text-text-muted">
            An agent whose character has a task's role picks it up once it is done with its turn,
            and a role nobody in the office has gets an agent. Give characters a role in the
            Characters view.
          </p>
        )}
        {room && !roomRole && (
          <p className="text-sm text-text-muted m-0" data-testid="task-board-room">
            This board stands in the {room.name} room, which has no role yet: give it one in the
            layout editor's Areas.
          </p>
        )}
        <div
          className="flex flex-wrap items-center gap-4"
          role="group"
          aria-label="Filter tasks by role"
          data-testid="task-board-filter"
        >
          <span className="text-sm text-text-muted">Show:</span>
          <Button
            size="sm"
            variant={filter ? 'ghost' : 'active'}
            aria-pressed={!filter}
            onClick={() => setFilter('')}
          >
            All
          </Button>
          {roles.map((r) => (
            <Button
              key={r}
              size="sm"
              variant={normalizeRole(filter) === normalizeRole(r) ? 'active' : 'ghost'}
              aria-pressed={normalizeRole(filter) === normalizeRole(r)}
              onClick={() => setFilter(r)}
            >
              {r}
              {normalizeRole(r) === normalizeRole(roomRole) ? ' (room)' : ''}
            </Button>
          ))}
        </div>

        {linear && (
          <LinearBoardView
            key={roomRole}
            linear={linear}
            tasks={shownTasks}
            roles={roles}
            defaultRole={roomRole}
            agentOf={agentOf}
          />
        )}

        {!linear && !openTask && (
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

        {!linear && !openTask && (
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

        {linear ? null : openTask ? (
          <TaskDetail
            key={openTask.id}
            task={openTask}
            roles={roles}
            agentOf={agentOf}
            onClose={() => setOpenTaskId(null)}
          />
        ) : (
          <div className="grid gap-6 [grid-template-columns:repeat(auto-fit,minmax(200px,1fr))]">
            {TASK_COLUMNS.map((column) => (
              <TaskColumn
                key={column.state}
                state={column.state}
                label={column.label}
                tasks={shownTasks.filter((t) => t.state === column.state)}
                agentOf={agentOf}
                onOpen={setOpenTaskId}
              />
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

function TaskColumn({
  state,
  label,
  tasks,
  agentOf,
  onOpen,
}: {
  state: TaskState;
  label: string;
  tasks: Task[];
  agentOf: (agentId: number) => TaskAgent | undefined;
  onOpen: (taskId: string) => void;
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
        <span className="ml-auto text-text-muted">
          <PixelText text={String(tasks.length)} />
        </span>
      </header>
      {shown.length === 0 && <span className="text-xs text-text-muted">Nothing here</span>}
      {shown.map((task) => (
        <TaskCard key={task.id} task={task} agentOf={agentOf} onOpen={() => onOpen(task.id)} />
      ))}
    </section>
  );
}

/** A task on the board: pressing it opens it, to read it whole and change it. */
function TaskCard({
  task,
  agentOf,
  onOpen,
}: {
  task: Task;
  agentOf: (agentId: number) => TaskAgent | undefined;
  onOpen: () => void;
}) {
  const agent = task.agentId !== undefined ? agentOf(task.agentId) : undefined;
  return (
    <button
      type="button"
      aria-label={task.title}
      data-testid="task-card"
      onClick={onOpen}
      className="flex flex-col gap-3 p-4 bg-bg border-2 border-border shadow-pixel text-left cursor-pointer hover:border-text-muted"
      style={{ borderLeftColor: TASK_STATE_COLORS[task.state] }}
    >
      <span className="text-sm text-text break-words">{task.title}</span>
      {task.details && (
        <span className="text-xs text-text-muted break-words line-clamp-3">{task.details}</span>
      )}
      <span className="flex flex-wrap items-center gap-4 text-xs text-text-muted">
        <span className="px-3 border border-border">{task.role || 'any role'}</span>
        {agent && (
          <span className="inline-flex items-center gap-3" title={agent.label}>
            <CharacterMugShot palette={agent.palette} repeat={agent.repeat} zoom={1} />
            {agent.label}
          </span>
        )}
      </span>
    </button>
  );
}

/** "5m ago", "3h ago"; a moment ago or a date as timeAgo writes them ("NOW", "OCT 13"). */
const ago = (at: number, now: number): string => {
  const when = timeAgo(at, now);
  return /^\d+[mhd]$/.test(when) ? `${when} ago` : when;
};

/**
 * One task, whole: its text, role and column to change, who works it, when it came. Saving
 * sends what changed (updateTask); the board redraws from the answer. Moving it back to To do
 * frees it from its agent, as on the server.
 */
function TaskDetail({
  task,
  roles,
  agentOf,
  onClose,
}: {
  task: Task;
  roles: readonly string[];
  agentOf: (agentId: number) => TaskAgent | undefined;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(task.title);
  const [details, setDetails] = useState(task.details);
  const [role, setRole] = useState(task.role ?? '');
  const [state, setState] = useState<TaskState>(task.state);
  const [now] = useState(() => Date.now());
  const agent = task.agentId !== undefined ? agentOf(task.agentId) : undefined;
  // The role it has stays offered even if no character has it any more.
  const roleChoices = role && !roles.includes(role) ? [role, ...roles] : roles;
  const changes = {
    ...(title.trim() && title.trim() !== task.title ? { title: title.trim() } : {}),
    ...(details.trim() !== task.details ? { details: details.trim() } : {}),
    ...(role !== (task.role ?? '') ? { role } : {}),
    ...(state !== task.state ? { state } : {}),
  };
  const dirty = Object.keys(changes).length > 0;

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || !title.trim()) return;
    transport.send({ type: 'updateTask', id: task.id, ...changes });
    onClose();
  };

  return (
    <form
      onSubmit={save}
      aria-label={`Task ${task.title}`}
      data-testid="task-detail"
      className="flex flex-col gap-6 p-8 border-2 border-border bg-bg-dark"
      style={{ borderLeftColor: TASK_STATE_COLORS[task.state] }}
    >
      <div className="flex items-center gap-6">
        <Button type="button" size="sm" variant="ghost" icon="prev" onClick={onClose}>
          Board
        </Button>
        <span className="text-xs text-text-muted ml-auto">
          <PixelText text={`added ${ago(task.createdAt, now)}`} smaller />
          {task.updatedAt !== task.createdAt && (
            <>
              {' · '}
              <PixelText text={`changed ${ago(task.updatedAt, now)}`} smaller />
            </>
          )}
        </span>
      </div>
      <label className="flex flex-col gap-2 text-xs text-text-muted">
        Title
        <input
          type="text"
          value={title}
          maxLength={MAX_TASK_TITLE_LENGTH}
          onChange={(e) => setTitle(e.target.value)}
          className={FIELD}
        />
      </label>
      <label className="flex flex-col gap-2 text-xs text-text-muted">
        Details
        <textarea
          value={details}
          rows={8}
          maxLength={MAX_TASK_DETAILS_LENGTH}
          placeholder="What to do, where, what should come back"
          onChange={(e) => setDetails(e.target.value)}
          className={`${FIELD} resize-y`}
        />
      </label>
      <div className="flex flex-wrap gap-8">
        <label className="flex flex-col gap-2 text-xs text-text-muted">
          Role
          <select value={role} onChange={(e) => setRole(e.target.value)} className={FIELD}>
            <option value="">Any role</option>
            {roleChoices.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-2 text-xs text-text-muted">
          Column
          <select
            value={state}
            onChange={(e) => setState(e.target.value as TaskState)}
            className={FIELD}
          >
            {TASK_COLUMNS.map((c) => (
              <option key={c.state} value={c.state}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-col gap-2 text-xs text-text-muted">
          Agent
          {agent ? (
            <span className="inline-flex items-center gap-3 text-sm text-text py-2">
              <CharacterMugShot palette={agent.palette} repeat={agent.repeat} zoom={1} />
              {agent.label}
            </span>
          ) : (
            <span className="text-sm py-2">
              {task.state === 'todo' ? 'Not picked up yet' : 'None'}
            </span>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-6">
        <Button
          type="submit"
          variant="accent"
          size="md"
          icon="save"
          disabled={!dirty || !title.trim()}
        >
          Save
        </Button>
        <Button type="button" size="md" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <ArmedButton
          className="ml-auto text-sm py-2 px-8 border-2 border-border bg-btn-bg cursor-pointer"
          label="Delete"
          confirmLabel="Press again to delete"
          onConfirm={() => {
            transport.send({ type: 'removeTask', id: task.id });
            onClose();
          }}
        />
      </div>
    </form>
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
