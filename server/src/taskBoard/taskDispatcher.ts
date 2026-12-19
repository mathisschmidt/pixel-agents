/**
 * Hands the task board's tasks to agents, and follows them to Done.
 *
 * It only LISTENS: to the store's broadcasts (the very `agentStatus` and `tasksLoaded`
 * messages every office receives) and to agents coming and going. So it needs no hook into
 * the runtime, works the same in hooks and heuristic mode, and on both surfaces; each
 * surface only says how to type into one of its agents' terminals (TaskDelivery).
 *
 * The rules:
 * - An agent works the board only if the character it wears has roles, and only if the
 *   office can type into its terminal (a launched agent, never an adopted or headless one,
 *   never a teammate or a sub-agent). It takes a task when its roles hold everything the
 *   task needs: its role, or every label of a Linear ticket (core/src/tasks.ts rolesTake).
 * - It picks up a task once it is Done (its turn ended, nothing pending) and has rested
 *   TASK_PICKUP_DELAY_MS — or, freshly launched, after TASK_BOOT_DELAY_MS: the oldest To do
 *   task its roles take (core/src/tasks.ts). The task goes to Doing, and its prompt is typed
 *   into the terminal.
 * - Its next turn end settles the task: Waiting when it asked the user something, Done
 *   otherwise. A turn end heard before the agent was seen active again is the previous turn's
 *   and settles nothing.
 * - One character, one session: a task goes only to a FREE character of its role. Where the
 *   surface can (standalone), a To do task no free agent in the office will take staffs its
 *   role: a sleeping agent wearing a character with the role first (TaskDelivery.wake, its
 *   resumed session starting on the task), else a character with the role no agent wears
 *   (TaskDelivery.launch). A character already at work is never launched again: with none
 *   free, the task waits. More hands are the user's call (a new or duplicated character). A
 *   task needing no role is staffed the same way, by any character with a role.
 * - An agent that leaves the office hands its task back to To do, where it waits for a free
 *   agent of its role: closing an agent never launches its replacement. A task still held by
 *   an agent that is not in the office once it has settled (the server stopped under it) goes
 *   back to To do the same way.
 */

import { charactersForRole } from '../../../core/src/characterDirectories.js';
import type { Task } from '../../../core/src/messages.js';
import { nextTaskFor, takesTask, taskNeeds, taskOf, taskPrompt } from '../../../core/src/tasks.js';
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
  /** Launch a new agent wearing character `palette` (no agent wears it), its session
   *  starting on `prompt`, a task needing `needs` (its role or labels). Its id, or null when
   *  it could not start. Absent: this surface never launches for tasks. */
  launch?(palette: number, prompt: string, needs: readonly string[]): number | null;
  /** Wake a sleeping agent, its resumed session starting on `prompt`. False when it can't.
   *  Absent: this surface has no sleeping agents. */
  wake?(agentId: number, prompt: string): boolean;
  /** Whether this agent is asleep (it has roles, but no process to type into). */
  isAsleep?(agentId: number): boolean;
}

export interface TaskDispatcherOptions {
  /** The roles of the character an agent wears (default: its profile's roles; none for a
   *  teammate or sub-agent, whose work is its lead's). */
  rolesOf?: (agentId: number) => readonly string[];
  /** The character an agent's session holds, a palette (default: the one a top-level agent
   *  wears; none for a teammate or sub-agent, which wears its lead's). */
  characterOf?: (agentId: number) => number | undefined;
  /** The characters whose roles take a task needing `needs` (every one of them), palettes in
   *  the cast's order (default: from the profiles). */
  charactersFor?: (needs: readonly string[]) => number[];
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
  private readonly rolesOf: (agentId: number) => readonly string[];
  private readonly characterOf: (agentId: number) => number | undefined;
  private readonly charactersFor: (needs: readonly string[]) => number[];
  private readonly pickupDelayMs: number;
  private readonly bootDelayMs: number;
  private disposed = false;

  constructor(
    private readonly store: AgentStateStore,
    private readonly delivery: TaskDelivery,
    options: TaskDispatcherOptions = {},
  ) {
    this.rolesOf = options.rolesOf ?? ((id) => this.characterRoles(id));
    this.characterOf = options.characterOf ?? ((id) => this.wornCharacter(id));
    this.charactersFor =
      options.charactersFor ??
      ((needs) => charactersForRole(getCharacterProfiles(), needs, { anyRole: true }));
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

  /** The character a top-level agent wears. Teammates wear their lead's look, but they are
   *  its session's, not a character's own. */
  private wornCharacter(agentId: number): number | undefined {
    const agent = this.store.get(agentId);
    if (!agent || agent.leadAgentId !== undefined) return undefined;
    return agent.palette;
  }

  /** The roles of the character a top-level agent wears (the board is a lead's work, not
   *  its teammates'). */
  private characterRoles(agentId: number): readonly string[] {
    const palette = this.wornCharacter(agentId);
    return palette === undefined ? [] : (getCharacterProfiles()[palette]?.roles ?? []);
  }

  private readonly onAgentAdded = (id: number): void => {
    if (this.store.get(id)?.turnActive) return;
    this.markFree(id, this.bootDelayMs);
  };

  private readonly onAgentRemoved = (id: number): void => {
    this.freeFrom.delete(id);
    this.activeSinceHandOff.delete(id);
    this.cancel(id);
    this.release(id, { holdFromLaunch: true });
  };

  /** The tasks `id` holds go back to To do. Held from launch (its agent left): they wait for
   *  a free agent and never start one. */
  private release(id: number, { holdFromLaunch = false } = {}): void {
    changeTasks(this.broadcast, (tasks) => {
      const mine = tasks.filter((t) => t.agentId === id && t.state !== 'done');
      if (mine.length === 0) return null;
      for (const task of mine) {
        if (holdFromLaunch) this.heldFromLaunch.add(task.id);
        task.state = 'todo';
        delete task.agentId;
        task.updatedAt = Date.now();
      }
      return tasks;
    });
  }

  private readonly onBroadcast = (message: Record<string, unknown>): void => {
    if (this.disposed) return;
    if (message.type === 'tasksLoaded') {
      // A task may have come in (or been freed): every free agent looks again, and a role
      // nobody in the office has gets an agent.
      for (const id of this.freeFrom.keys()) this.schedule(id, 0);
      this.wakeForWaitingTasks();
      return;
    }
    if (message.type === 'agentSessionReset' && typeof message.id === 'number') {
      // A fresh session knows nothing of the task its old one held: back to To do, for any
      // free agent of its role (this one too, once its CLI is up).
      this.release(message.id);
      this.activeSinceHandOff.delete(message.id);
      this.markFree(message.id, this.bootDelayMs);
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
    const task = nextTaskFor(tasks, this.rolesOf(id));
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
   * Staff the To do tasks no free agent in the office will take: wake a sleeping agent of
   * their role, else launch a character of it no agent wears (one task per character).
   * Deferred: it runs after the broadcast that prompted it has reached every listener.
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
    const tasks = getTasks();
    // Agents free to pick up a task (they will, once rested): each covers one task, the ones
    // with the fewest roles first, so an agent of several roles is kept for what only it takes.
    const free = [...this.freeFrom.keys()]
      .filter(
        (id) =>
          this.store.has(id) &&
          this.delivery.canDeliver(id) &&
          !taskOf(tasks, id) &&
          this.rolesOf(id).length > 0,
      )
      .sort((a, b) => this.rolesOf(a).length - this.rolesOf(b).length);
    // Sleepers, by the character they wear; and every character a session holds.
    const sleeperOf = new Map<number, number>();
    const worn = new Set<number>();
    for (const id of this.store.keys()) {
      const palette = this.characterOf(id);
      if (palette === undefined) continue;
      worn.add(palette);
      if (isAsleep?.(id) && !taskOf(tasks, id)) sleeperOf.set(palette, id);
    }
    const todo = tasks
      .filter((t) => t.state === 'todo' && !this.heldFromLaunch.has(t.id))
      .sort((a, b) => a.createdAt - b.createdAt);
    for (const task of todo) {
      const taker = free.findIndex((id) => takesTask(this.rolesOf(id), task));
      if (taker >= 0) {
        free.splice(taker, 1);
        continue;
      }
      // No free agent takes it: one of the characters it fits (for a task needing nothing,
      // any character with a role) gets it, woken if asleep, else launched in a new session
      // (as the user's New session would), the task its first prompt.
      const id = this.staff(this.charactersFor(taskNeeds(task)), task, sleeperOf, worn);
      if (id === null) continue; // every character of the role at work: the task waits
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

  /**
   * One of `characters` for a task: the first one asleep, woken on it; else the first no
   * session holds, launched on it. Its agent's id, or null when every one is at work (or
   * would not start). What it takes is marked, so the next task of the pass looks further.
   */
  private staff(
    characters: number[],
    task: Task,
    sleeperOf: Map<number, number>,
    worn: Set<number>,
  ): number | null {
    const prompt = taskPrompt(task);
    for (const palette of characters) {
      const sleeper = sleeperOf.get(palette);
      if (sleeper === undefined) continue;
      sleeperOf.delete(palette);
      if (this.delivery.wake?.(sleeper, prompt)) return sleeper;
    }
    if (!this.delivery.launch) return null;
    for (const palette of characters) {
      if (worn.has(palette)) continue;
      worn.add(palette);
      const id = this.delivery.launch(palette, prompt, taskNeeds(task));
      if (id !== null) return id;
    }
    return null;
  }
}
