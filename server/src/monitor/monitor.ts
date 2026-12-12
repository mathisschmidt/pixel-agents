/**
 * The monitor (standalone): every agent of every project in one snapshot — what runs and
 * what sleeps, each one's CPU and memory, its tokens — and every project's tokens, today and
 * in all. Built on request (`requestMonitor`, polled while the monitor is open), sent to the
 * asker alone.
 */

import * as os from 'os';
import * as path from 'path';

import type {
  Directory,
  MonitorAgent,
  MonitorAgentState,
  MonitorProject,
  MonitorSnapshot,
  TokenTotals,
} from '../../../core/src/messages.js';
import type { HookProvider } from '../../../core/src/provider.js';
import { taskOf } from '../../../core/src/tasks.js';
import type { AgentStateStore } from '../agentStateStore.js';
import { getCharacterProfiles } from '../characterProfilesStore.js';
import { TOKEN_READ_BUDGET_BYTES } from '../constants.js';
import { directoryTranscripts } from '../conversations.js';
import { getTasks } from '../taskBoard/taskBoard.js';
import type { TerminalSessions } from '../terminal/terminalSessions.js';
import type { AgentState } from '../types.js';
import { ProcessSampler } from './processStats.js';
import {
  addTokens,
  dayOf,
  NO_TOKENS,
  type ReadBudget,
  saveTokenUsage,
  transcriptTokens,
} from './tokenUsage.js';

export class AgentMonitor {
  private readonly sampler = new ProcessSampler();
  /** The last status each agent broadcast: whether it waits for the user's answer. */
  private readonly awaitingInput = new Set<number>();

  constructor(
    private readonly store: AgentStateStore,
    private readonly provider: HookProvider,
    private readonly terminals: () => TerminalSessions | undefined,
  ) {
    store.on('broadcast', this.onBroadcast);
    store.on('agentRemoved', this.onRemoved);
  }

  dispose(): void {
    this.store.off('broadcast', this.onBroadcast);
    this.store.off('agentRemoved', this.onRemoved);
    saveTokenUsage();
  }

  private readonly onBroadcast = (message: Record<string, unknown>): void => {
    if (message.type !== 'agentStatus' || typeof message.id !== 'number') return;
    if (message.status === 'waiting' && message.awaitingInput === true) {
      this.awaitingInput.add(message.id);
    } else {
      this.awaitingInput.delete(message.id);
    }
  };

  private readonly onRemoved = (id: number): void => {
    this.awaitingInput.delete(id);
  };

  /** One snapshot of every agent and of `directories` (plus the agents' own projects). */
  async snapshot(directories: readonly Directory[], now = Date.now()): Promise<MonitorSnapshot> {
    const terminals = this.terminals();
    const budget: ReadBudget = { bytes: TOKEN_READ_BUDGET_BYTES };
    const roots = new Map<number, number>();
    for (const id of this.store.keys()) {
      const pid = terminals?.get(id)?.pid;
      if (typeof pid === 'number') roots.set(id, pid);
    }
    const processes = await this.sampler.sample(roots, now);
    const profiles = getCharacterProfiles();
    const tasks = getTasks();

    const agents: MonitorAgent[] = [];
    for (const [id, agent] of this.store) {
      const stats = processes.byKey.get(id);
      const profile = agent.palette !== undefined ? profiles[agent.palette] : undefined;
      const task = taskOf(tasks, id);
      agents.push({
        id,
        name: agent.agentName ?? profile?.name ?? agent.directoryName ?? `Agent ${id}`,
        palette: agent.palette,
        repeat: agent.repeat,
        directoryName: agent.directoryName ?? projectName(agent),
        role: profile?.roles?.length ? profile.roles.join(', ') : undefined,
        state: this.stateOf(id, agent),
        live: !agent.asleep,
        managed: agent.asleep === true || roots.has(id),
        pid: roots.get(id),
        cpuPercent: stats?.cpuPercent,
        memoryBytes: stats?.memoryBytes,
        startedAt: agent.asleep ? undefined : agent.startedAt,
        taskTitle: task?.title,
        contextTokens: agent.contextReported ? agent.contextTokens : undefined,
        maxContextTokens: agent.contextReported ? agent.maxContextTokens : undefined,
        tokens: agent.jsonlFile
          ? (transcriptTokens(agent.jsonlFile, budget, this.provider.sessionFiles?.usageRecord)
              ?.totals ?? NO_TOKENS)
          : NO_TOKENS,
      });
    }

    const projects = this.projects(directories, budget, dayOf(undefined, new Date(now)));
    saveTokenUsage();
    return {
      type: 'monitorSnapshot',
      sampledAt: now,
      host: {
        platform: process.platform,
        cpuCount: os.cpus().length,
        totalMemoryBytes: os.totalmem(),
        freeMemoryBytes: os.freemem(),
        loadAverage: os.loadavg()[0],
        serverMemoryBytes: process.memoryUsage().rss,
        processStats: processes.available,
      },
      agents,
      projects,
    };
  }

  private stateOf(id: number, agent: AgentState): MonitorAgentState {
    if (agent.asleep) return 'asleep';
    if (agent.permissionSent) return 'permission';
    if (agent.turnActive || agent.activeToolIds.size > 0) return 'working';
    return this.awaitingInput.has(id) ? 'waiting' : 'idle';
  }

  /** Every project: the Directories, then any project an agent runs in that none covers. */
  private projects(
    directories: readonly Directory[],
    budget: ReadBudget,
    today: string,
  ): MonitorProject[] {
    const all = new Map<string, Directory>();
    for (const directory of directories) all.set(directory.path, directory);
    for (const agent of this.store.values()) {
      if (!agent.cwd || all.has(agent.cwd)) continue;
      all.set(agent.cwd, {
        name: agent.directoryName ?? path.basename(agent.cwd),
        path: agent.cwd,
        source: 'host',
      });
    }
    const projects: MonitorProject[] = [];
    for (const directory of all.values()) {
      const files = directoryTranscripts(directory, this.provider);
      let tokens: TokenTotals = NO_TOKENS;
      let tokensToday: TokenTotals = NO_TOKENS;
      for (const file of files) {
        const entry = transcriptTokens(file.path, budget, this.provider.sessionFiles?.usageRecord);
        if (!entry) continue;
        tokens = addTokens(tokens, entry.totals);
        tokensToday = addTokens(tokensToday, entry.byDay[today] ?? NO_TOKENS);
      }
      const agents = [...this.store.values()].filter((a) => a.cwd === directory.path);
      projects.push({
        name: directory.name,
        path: directory.path,
        sessions: files.length,
        liveAgents: agents.filter((a) => !a.asleep).length,
        asleepAgents: agents.filter((a) => a.asleep).length,
        tokens,
        tokensToday,
      });
    }
    return projects;
  }
}

/** The project an agent without a Directory name runs in, from its cwd. */
function projectName(agent: AgentState): string | undefined {
  return agent.cwd ? path.basename(agent.cwd) : undefined;
}
