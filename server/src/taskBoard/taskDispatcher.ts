/**
 * Hands the task board's tasks to agents, and follows them to Done.
 *
 * It only LISTENS: to the store's broadcasts (the very `agentStatus` and `tasksLoaded`
 * messages every office receives) and to agents coming and going. So it needs no hook into
 * the runtime, works the same in hooks and heuristic mode, and on both surfaces; each
 * surface only says how to type into one of its agents' terminals (TaskDelivery).
 *
 * The rules:
 * - An agent works the board only if the character it wears has a role, and only if the
 *   office can type into its terminal (a launched agent, never an adopted or headless one,
 *   never a teammate or a sub-agent).
 * - It picks up a task once it is Done (its turn ended, nothing pending) and has rested
 *   TASK_PICKUP_DELAY_MS — or, freshly launched, after TASK_BOOT_DELAY_MS: the oldest To do
 *   task its role takes (core/src/tasks.ts). The task goes to Doing, and its prompt is typed
 *   into the terminal.
 * - Its next turn end settles the task: Waiting when it asked the user something, Done
 *   otherwise. A turn end heard before the agent was seen active again is the previous turn's
 *   and settles nothing.
 * - A To do task whose role NO live agent in the office has staffs the role, where the surface
 *   can (standalone): a sleeping agent with that role first (TaskDelivery.wake, its resumed
 *   session starting on the task), else a new agent wearing the first character with that
 *   role (TaskDelivery.launch). A task for any role waits for an agent.
 * - An agent that leaves the office hands its task back to To do, where it waits for a free
 *   agent of its role: closing an agent never launches its replacement. A task still held by
 *   an agent that is not in the office once it has settled (the server stopped under it) goes
 *   back to To do the same way.
 */

import type { Task } from '../../../core/src/messages.js';
import { nextTaskFor, normalizeRole, taskOf, taskPrompt } from '../../../core/src/tasks.js';
import type { AgentStateStore } from '../agentStateStore.js';
import { getCharacterProfiles } from '../characterProfilesStore.js';
import { TASK_BOOT_DELAY_MS, TASK_PICKUP_DELAY_MS } from '../constants.js';
import { changeTasks, getTasks } from './taskBoard.js';

/** How a surface types into its agents' terminals. */
export interface TaskDelivery {
  /** Whether the office owns a live terminal for this agent. */
  canDeliver(agentId: number): boolean;
  /** Type `prompt` into the agent's terminal and submit it. */
  deliver(agentId: number, prompt: string): void;
  /** Launch a new agent wearing character `palette`, its session starting on `prompt`.
   *  Its id, or null when it could not start. Absent: this surface never launches for tasks. */
  launch?(palette: number, prompt: string): number | null;
  /** Wake a sleeping agent, its resumed session starting on `prompt`. False when it can't.
   *  Absent: this surface has no sleeping agents. */
  wake?(agentId: number, prompt: string): boolean;
  /** Whether this agent is asleep (it has a role, but no process to type into). */
  isAsleep?(agentId: number): boolean;
}

export interface TaskDispatcherOptions {
  /** The role of the character an agent wears (default: its profile's role). */
  roleOf?: (agentId: number) => string | undefined;
  /** The character to wake for a role: a palette, or undefined when no character has it
   *  (default: the first profile with that role). */
  characterFor?: (role: string) => number | undefined;
  pickupDelayMs?: number;
  bootDelayMs?: number;
}

/** Bracketed paste: a TUI takes the whole text as one paste (newlines included) instead of
 *  submitting at the first newline. The caller presses Enter after it. */
export function pastedText(text: string): string {
  return `\x1b[200~${text.replace(/\x1b/g, '')}\x1b[201~`;
}

export class TaskDispatcher {
  /** Agents free to take a task, and the time from which they may. */
  private readonly freeFrom = new Map<number, number>();
  /** Agents seen active since they were handed their task (their next turn end settles it). */
  private readonly activeSinceHandOff = new Set<number>();
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();
  /** Tasks whose agent left: they wait for a free agent and never launch one. */
  private readonly heldFromLaunch = new Set<string>();
  private readonly roleOf: (agentId: number) => string | undefined;
  private readonly characterFor: (role: string) => number | undefined;
  private readonly pickupDelayMs: number;
  private readonly bootDelayMs: number;
  private disposed = false;

  constructor(
    private readonly store: AgentStateStore,
    private readonly delivery: TaskDelivery,
    options: TaskDispatcherOptions = {},
  ) {
    this.roleOf = options.roleOf ?? ((id) => this.characterRole(id));
    this.characterFor = options.characterFor ?? firstCharacterWithRole;
    this.pickupDelayMs = options.pickupDelayMs ?? TASK_PICKUP_DELAY_MS;
    this.bootDelayMs = options.bootDelayMs ?? TASK_BOOT_DELAY_MS;
    store.on('broadcast', this.onBroadcast);
    store.on('agentAdded', this.onAgentAdded);
    store.on('agentRemoved', this.onAgentRemoved);
    // Agents already in the office (restored, reattached) are free once they're settled.
    for (const id of store.keys()) this.onAgentAdded(id);
    this.wakeForWaitingTasks();
    this.orphanTimer = setTimeout(() => this.releaseOrphans(), this.bootDelayMs);
  }

  private orphanTimer: ReturnType<typeof setTimeout> | null = null;

  /** Tasks held by agents that aren't in the office go back to To do, and so does a doing
   *  task whose agent is asleep (the server stopped under it): the next pass wakes that agent
   *  on it again, since it is the role's sleeper. A task waiting on the user stays with its
   *  sleeping agent: the user's answer wakes it. */
  private releaseOrphans(): void {
    this.orphanTimer = null;
    if (this.disposed) return;
    changeTasks(this.broadcast, (tasks) => {
      const orphans = tasks.filter(
        (t) =>
          (t.state === 'doing' || t.state === 'waiting') &&
          (t.agentId === undefined ||
            !this.store.has(t.agentId) ||
            (t.state === 'doing' && this.delivery.isAsleep?.(t.agentId) === true)),
      );
      if (orphans.length === 0) return null;
      for (const task of orphans) {
        task.state = 'todo';
        delete task.agentId;
        task.updatedAt = Date.now();
      }
      return tasks;
    });
  }

  dispose(): void {
    this.disposed = true;
    this.store.off('broadcast', this.onBroadcast);
    this.store.off('agentAdded', this.onAgentAdded);
    this.store.off('agentRemoved', this.onAgentRemoved);
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    if (this.orphanTimer) clearTimeout(this.orphanTimer);
  }

  private readonly broadcast = (message: Record<string, unknown>): void => {
    this.store.broadcast(message);
  };

  /** The role of the character a top-level agent wears. Teammates wear their lead's look,
   *  but the board is their lead's work, not theirs. */
  private characterRole(agentId: number): string | undefined {
    const agent = this.store.get(agentId);
    if (!agent || agent.leadAgentId !== undefined || agent.palette === undefined) return undefined;
    return getCharacterProfiles()[agent.palette]?.role;
  }

  private readonly onAgentAdded = (id: number): void => {
    if (this.store.get(id)?.turnActive) return;
    this.markFree(id, this.bootDelayMs);
  };

  private readonly onAgentRemoved = (id: number): void => {
    this.freeFrom.delete(id);
    this.activeSinceHandOff.delete(id);
    this.cancel(id);
    changeTasks(this.broadcast, (tasks) => {
      const mine = tasks.filter((t) => t.agentId === id && t.state !== 'done');
      if (mine.length === 0) return null;
      for (const task of mine) {
        this.heldFromLaunch.add(task.id);
        task.state = 'todo';
        delete task.agentId;
        task.updatedAt = Date.now();
      }
      return tasks;
    });
  };

  private readonly onBroadcast = (message: Record<string, unknown>): void => {
    if (this.disposed) return;
    if (message.type === 'tasksLoaded') {
      // A task may have come in (or been freed): every free agent looks again, and a role
      // nobody in the office has gets an agent.
      for (const id of this.freeFrom.keys()) this.schedule(id, 0);
      this.wakeForWaitingTasks();
      return;
    }
    if (message.type === 'agentAsleep' && typeof message.id === 'number') {
      // Asleep: no terminal to type into. Woken: like a fresh launch, once its CLI is up.
      if (message.asleep === true) {
        this.freeFrom.delete(message.id);
        this.cancel(message.id);
      } else {
        this.markFree(message.id, this.bootDelayMs);
      }
      return;
    }
    if (message.type !== 'agentStatus' || typeof message.id !== 'number') return;
    const id = message.id;
    if (message.status === 'active') this.onActive(id);
    else if (message.status === 'waiting') this.onTurnEnd(id, message.awaitingInput === true);
  };

  private onActive(id: number): void {
    this.freeFrom.delete(id);
    this.cancel(id);
    const task = taskOf(getTasks(), id);
    if (!task) return;
    this.activeSinceHandOff.add(id);
    // The user answered: back to work.
    if (task.state === 'waiting') this.setState(task.id, 'doing');
  }

  private onTurnEnd(id: number, awaitingInput: boolean): void {
    const task = taskOf(getTasks(), id);
    if (task) {
      // A turn end from before the hand-off was even read settles nothing.
      if (!this.activeSinceHandOff.has(id)) return;
      if (awaitingInput) {
        this.setState(task.id, 'waiting');
        return;
      }
      this.activeSinceHandOff.delete(id);
      this.setState(task.id, 'done');
    } else if (awaitingInput) {
      // Asking the user something of its own: not free until it is done.
      this.freeFrom.delete(id);
      this.cancel(id);
      return;
    }
    this.markFree(id, this.pickupDelayMs);
  }

  private setState(taskId: string, state: Task['state']): void {
    changeTasks(this.broadcast, (tasks) => {
      const task = tasks.find((t) => t.id === taskId);
      if (!task || task.state === state) return null;
      task.state = state;
      task.updatedAt = Date.now();
      return tasks;
    });
  }

  private markFree(id: number, afterMs: number): void {
    this.freeFrom.set(id, Date.now() + afterMs);
    this.schedule(id, afterMs);
  }

  private schedule(id: number, delayMs: number): void {
    this.cancel(id);
    const wait = Math.max(delayMs, (this.freeFrom.get(id) ?? 0) - Date.now());
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        this.pickUp(id);
      }, wait),
    );
  }

  private cancel(id: number): void {
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
  }

  /** Hand `id` its next task, if it is free, works the board and one is waiting for it. */
  private pickUp(id: number): void {
    if (this.disposed || !this.freeFrom.has(id) || !this.store.has(id)) return;
    if (!this.delivery.canDeliver(id)) return;
    const tasks = getTasks();
    if (taskOf(tasks, id)) return;
    const task = nextTaskFor(tasks, this.roleOf(id));
    if (!task) return;
    const claimed = changeTasks(this.broadcast, (all) => {
      const target = all.find((t) => t.id === task.id);
      if (!target || target.state !== 'todo') return null;
      target.state = 'doing';
      target.agentId = id;
      target.updatedAt = Date.now();
      return all;
    });
    if (!claimed) return;
    this.heldFromLaunch.delete(task.id);
    this.freeFrom.delete(id);
    this.activeSinceHandOff.delete(id);
    console.log(`[Pixel Agents] Task board: agent ${id} picks up "${task.title}"`);
    this.delivery.deliver(id, taskPrompt(task));
  }

  /**
   * Staff each To do task's role no live agent has: wake a sleeping agent of it, else launch
   * one (one per role: the next tasks of that role wait for it). Deferred: it runs after the broadcast that
   * prompted it has reached every listener.
   */
  private wakeForWaitingTasks(): void {
    if ((!this.delivery.launch && !this.delivery.wake) || this.wakeQueued) return;
    this.wakeQueued = true;
    setTimeout(() => {
      this.wakeQueued = false;
      if (!this.disposed) this.wakeNow();
    }, 0);
  }

  private wakeQueued = false;

  private wakeNow(): void {
    const { launch, wake, isAsleep } = this.delivery;
    if (!launch && !wake) return;
    const staffed = new Set<string>();
    const sleepers = new Map<string, number[]>();
    for (const id of this.store.keys()) {
      const role = normalizeRole(this.roleOf(id));
      if (!role) continue;
      if (this.delivery.canDeliver(id)) staffed.add(role);
      else if (isAsleep?.(id)) sleepers.set(role, [...(sleepers.get(role) ?? []), id]);
    }
    for (const task of getTasks()) {
      const role = normalizeRole(task.role);
      if (task.state !== 'todo' || !role || staffed.has(role) || this.heldFromLaunch.has(task.id)) {
        continue;
      }
      staffed.add(role); // one agent per role; its other tasks wait for it
      const id = this.wakeOrLaunch(role, taskPrompt(task), sleepers.get(role) ?? []);
      if (id === null) continue;
      changeTasks(this.broadcast, (all) => {
        const target = all.find((t) => t.id === task.id);
        if (!target || target.state !== 'todo') return null;
        target.state = 'doing';
        target.agentId = id;
        target.updatedAt = Date.now();
        return all;
      });
      this.freeFrom.delete(id);
      this.cancel(id);
      console.log(`[Pixel Agents] Task board: agent ${id} woke up for "${task.title}"`);
    }
  }

  /** A sleeping agent of the role, woken on the task; else a new one. Its id, or null. */
  private wakeOrLaunch(role: string, prompt: string, sleepers: number[]): number | null {
    for (const id of sleepers) {
      if (this.delivery.wake?.(id, prompt)) return id;
    }
    const palette = this.characterFor(role);
    if (palette === undefined || !this.delivery.launch) return null;
    return this.delivery.launch(palette, prompt);
  }
}

/** The first character whose role is `role` (a palette), or undefined. */
function firstCharacterWithRole(role: string): number | undefined {
  const wanted = normalizeRole(role);
  const index = getCharacterProfiles().findIndex((p) => normalizeRole(p.role) === wanted);
  return index < 0 ? undefined : index;
}
