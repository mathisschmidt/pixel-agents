/**
 * Puts idle agents to sleep (standalone): an agent that stayed Done for `afterMs` has its
 * process ended by the office, to free the machine. Its character, card and session stay;
 * it wakes for a task of its role (TaskDispatcher) or when the user presses it.
 *
 * Like the TaskDispatcher, it only listens to the store's broadcasts (the `agentStatus`
 * every office receives) and to agents coming and going.
 */

import { taskOf } from '../../../core/src/tasks.js';
import type { AgentStateStore } from '../agentStateStore.js';
import { getTasks } from '../taskBoard/taskBoard.js';

export class AgentSleepScheduler {
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly store: AgentStateStore,
    /** End this agent's process; false when it couldn't. */
    private readonly sleep: (agentId: number) => boolean,
    /** Whether the office runs this agent's process (only those can sleep). */
    private readonly hasProcess: (agentId: number) => boolean,
    private readonly afterMs: number,
  ) {
    store.on('broadcast', this.onBroadcast);
    store.on('agentAdded', this.onAgentAdded);
    store.on('agentRemoved', this.cancel);
    for (const id of store.keys()) this.onAgentAdded(id);
  }

  dispose(): void {
    this.store.off('broadcast', this.onBroadcast);
    this.store.off('agentAdded', this.onAgentAdded);
    this.store.off('agentRemoved', this.cancel);
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private readonly onAgentAdded = (id: number): void => {
    // A freshly launched agent nobody uses sleeps too, once it has been left alone as long.
    if (!this.store.get(id)?.turnActive) this.schedule(id);
  };

  private readonly onBroadcast = (message: Record<string, unknown>): void => {
    if (typeof message.id !== 'number') return;
    const id = message.id;
    if (message.type === 'agentStatus') {
      // Done (nothing pending): the countdown starts. Anything else stops it.
      if (message.status === 'waiting' && message.awaitingInput !== true) this.schedule(id);
      else this.cancel(id);
    } else if (message.type === 'agentToolPermission') {
      this.cancel(id);
    } else if (message.type === 'agentSessionReset') {
      // Started over with nothing to do: like a fresh launch, it may sleep later.
      this.schedule(id);
    } else if (message.type === 'agentAsleep') {
      // Woken without work: it may sleep again later. Asleep: nothing to count.
      if (message.asleep === false) this.schedule(id);
      else this.cancel(id);
    }
  };

  private schedule(id: number): void {
    if (this.afterMs <= 0) return;
    this.cancel(id);
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        if (this.mayGoToSleep(id)) this.sleep(id);
      }, this.afterMs),
    );
  }

  private readonly cancel = (id: number): void => {
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer);
    this.timers.delete(id);
  };

  /** Asleep only when nothing would be lost: its own process, at rest, no task of the
   *  board, no tool or background work still running. */
  private mayGoToSleep(id: number): boolean {
    const agent = this.store.get(id);
    if (!agent || agent.asleep || !this.hasProcess(id)) return false;
    if (agent.turnActive || agent.permissionSent) return false;
    if (agent.activeToolIds.size > 0 || agent.backgroundSpawns.size > 0) return false;
    return taskOf(getTasks(), id) === null;
  }
}
