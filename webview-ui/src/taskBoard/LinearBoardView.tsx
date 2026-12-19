/**
 * The task board when it lives in Linear: a simple view of the team, not a second Linear.
 * Four columns (Todo, In Progress, Blocked, Done) of the tickets the office works, each card
 * with its identifier, title, labels and the character working it. Pressing a card shows the
 * ticket and opens it in Linear; editing happens there. One line adds a ticket to Todo, its
 * role as a label.
 *
 * Like the board it replaces, nothing here changes the tickets itself: it asks (addTask) and
 * redraws from the server's tasksLoaded, which follows Linear every LINEAR_POLL_SECONDS.
 */

import { type FormEvent, type ReactNode, useState } from 'react';

import type { LinearBoard, Task } from '../../../core/src/messages.js';
import { isWebUrl, MAX_TASK_TITLE_LENGTH } from '../../../core/src/tasks.js';
import { CharacterMugShot } from '../components/CharacterMugShot.js';
import { Button } from '../components/ui/Button.js';
import { PixelText } from '../components/ui/PixelText.js';
import { LINEAR_POLL_SECONDS, LINEAR_TASK_COLUMNS, TASK_STATE_COLORS } from '../constants.js';
import { timeAgo } from '../conversations/timeAgo.js';
import { transport } from '../transport/index.js';
import type { TaskAgent } from './TaskBoardModal.js';

const FIELD = 'text-sm py-2 px-4 bg-bg border-2 border-border rounded-none text-text';
const LINK =
  'inline-flex items-center gap-4 text-sm py-2 px-12 border-2 border-accent bg-accent text-text no-underline hover:bg-accent-bright';

/** A link that opens in a new tab, without handing the page an opener. */
function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  if (!isWebUrl(href)) return null;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={LINK}>
      {children}
    </a>
  );
}

export function LinearBoardView({
  linear,
  tasks,
  roles,
  defaultRole,
  agentOf,
}: {
  linear: LinearBoard;
  /** The tickets to show (the board's filter applied). */
  tasks: readonly Task[];
  /** The roles the cast has: what a new ticket can be labelled for. */
  roles: readonly string[];
  /** The role a new ticket starts with (a room's). */
  defaultRole: string;
  agentOf: (agentId: number) => TaskAgent | undefined;
}) {
  const [title, setTitle] = useState('');
  const [role, setRole] = useState(defaultRole);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = openId ? tasks.find((t) => t.id === openId) : undefined;

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    transport.send({ type: 'addTask', title: title.trim(), role: role || undefined });
    setTitle('');
  };

  if (open) {
    return <LinearTicket task={open} agentOf={agentOf} onClose={() => setOpenId(null)} />;
  }

  return (
    <div className="flex flex-col gap-8" data-testid="linear-board">
      <div className="flex flex-wrap items-center gap-6">
        <p className="text-sm text-text-muted m-0 flex-1 min-w-[min(260px,100%)]">
          This board is the Linear team {linear.team}. A character takes a ticket when its roles
          hold every label on it, and works it under its nickname. The office reads Linear every{' '}
          <PixelText text={`${LINEAR_POLL_SECONDS}s`} smaller />.
        </p>
        {linear.url && <ExternalLink href={linear.url}>Open {linear.team} in Linear</ExternalLink>}
      </div>

      <form
        onSubmit={add}
        aria-label="New ticket"
        className="flex flex-wrap items-center gap-4 p-4 border-2 border-border bg-bg-dark"
      >
        <input
          type="text"
          value={title}
          placeholder="New ticket in Todo"
          aria-label="Title"
          maxLength={MAX_TASK_TITLE_LENGTH}
          onChange={(e) => setTitle(e.target.value)}
          className={`${FIELD} flex-1 min-w-[min(220px,100%)]`}
        />
        <select
          value={role}
          aria-label="Label"
          onChange={(e) => setRole(e.target.value)}
          className={FIELD}
        >
          <option value="">No label</option>
          {roles.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <Button type="submit" variant="accent" size="md" disabled={!title.trim()} icon="plus">
          Add to Linear
        </Button>
      </form>

      <div className="grid gap-6 [grid-template-columns:repeat(auto-fit,minmax(200px,1fr))]">
        {LINEAR_TASK_COLUMNS.map((column) => {
          const inColumn = tasks.filter((t) => t.state === column.state);
          // Done: the newest on top; elsewhere the oldest first, the order characters take them.
          const shown = column.state === 'done' ? [...inColumn].reverse() : inColumn;
          return (
            <section
              key={column.state}
              aria-label={column.label}
              data-testid={`task-column-${column.state}`}
              className="flex flex-col gap-4 p-4 bg-bg-dark border-2 border-border min-h-80"
            >
              <header className="flex items-center gap-4 text-sm">
                <span
                  className="inline-block w-8 h-8"
                  style={{ background: TASK_STATE_COLORS[column.state] }}
                />
                <span className="text-text">{column.label}</span>
                <span className="ml-auto text-text-muted">
                  <PixelText text={String(inColumn.length)} />
                </span>
              </header>
              {shown.length === 0 && <span className="text-xs text-text-muted">Nothing here</span>}
              {shown.map((task) => (
                <TicketCard
                  key={task.id}
                  task={task}
                  agentOf={agentOf}
                  onOpen={() => setOpenId(task.id)}
                />
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

/** The labels a ticket needs, as small chips. */
function Labels({ task }: { task: Task }) {
  const labels = task.labels ?? (task.role ? [task.role] : []);
  if (labels.length === 0) return <span className="px-3 border border-border">no label</span>;
  return (
    <>
      {labels.map((label) => (
        <span key={label} className="px-3 border border-border">
          {label}
        </span>
      ))}
    </>
  );
}

function TicketCard({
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
      aria-label={`${task.ref ?? ''} ${task.title}`.trim()}
      data-testid="task-card"
      onClick={onOpen}
      className="flex flex-col gap-3 p-4 bg-bg border-2 border-border shadow-pixel text-left cursor-pointer hover:border-text-muted"
      style={{ borderLeftColor: TASK_STATE_COLORS[task.state] }}
    >
      {task.ref && (
        <span className="text-xs text-text-muted">
          <PixelText text={task.ref} smaller />
        </span>
      )}
      <span className="text-sm text-text break-words">{task.title}</span>
      <span className="flex flex-wrap items-center gap-4 text-xs text-text-muted">
        <Labels task={task} />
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

/** One ticket: what it says, who works it, and the way to it in Linear. */
function LinearTicket({
  task,
  agentOf,
  onClose,
}: {
  task: Task;
  agentOf: (agentId: number) => TaskAgent | undefined;
  onClose: () => void;
}) {
  const [now] = useState(() => Date.now());
  const agent = task.agentId !== undefined ? agentOf(task.agentId) : undefined;
  const column = LINEAR_TASK_COLUMNS.find((c) => c.state === task.state)?.label ?? task.state;
  return (
    <article
      aria-label={`Ticket ${task.ref ?? task.title}`}
      data-testid="task-detail"
      className="flex flex-col gap-6 p-8 border-2 border-border bg-bg-dark"
      style={{ borderLeftColor: TASK_STATE_COLORS[task.state] }}
    >
      <div className="flex flex-wrap items-center gap-6">
        <Button type="button" size="sm" variant="ghost" icon="prev" onClick={onClose}>
          Board
        </Button>
        {task.ref && <PixelText text={task.ref} />}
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
      <h3 className="m-0 text-lg text-text break-words">{task.title}</h3>
      <div className="flex flex-wrap items-center gap-4 text-xs text-text-muted">
        <span className="text-text">{column}</span>
        <Labels task={task} />
        {agent ? (
          <span className="inline-flex items-center gap-3 text-sm text-text">
            <CharacterMugShot palette={agent.palette} repeat={agent.repeat} zoom={1} />
            {agent.label}
          </span>
        ) : (
          <span>{task.state === 'todo' ? 'Not picked up yet' : 'No character here'}</span>
        )}
      </div>
      {task.details.trim() ? (
        <p className="m-0 text-sm text-text whitespace-pre-wrap break-words max-h-[40vh] overflow-y-auto">
          {task.details}
        </p>
      ) : (
        <p className="m-0 text-sm text-text-muted">No description.</p>
      )}
      <div className="flex flex-wrap items-center gap-6">
        {task.url ? (
          <ExternalLink href={task.url}>Open in Linear</ExternalLink>
        ) : (
          <span className="text-sm text-text-muted">No link to it in Linear.</span>
        )}
        <span className="text-xs text-text-muted">Edit it in Linear: the board follows.</span>
      </div>
    </article>
  );
}
