/**
 * Standalone's TaskDelivery: an agent's task is typed into the PTY this server runs it in;
 * a role no awake agent has wakes a sleeping agent of it (its session resumed in a new PTY,
 * starting on the task) or, with none, launches one. The paste and the Enter go apart
 * (TASK_PROMPT_SUBMIT_DELAY_MS), so the TUI has read the whole paste before it submits it.
 */

import type { HookProvider } from '../../../core/src/provider.js';
import type { AgentRuntime } from '../agentRuntime.js';
import type { AgentStateStore } from '../agentStateStore.js';
import { TASK_PROMPT_SUBMIT_DELAY_MS } from '../constants.js';
import { type HostDirectoryEntry, listDirectories } from '../directories.js';
import { launchStandaloneAgent, wakeAgent } from '../terminal/standaloneAgentLauncher.js';
import type { TerminalSessions } from '../terminal/terminalSessions.js';
import { pastedText, type TaskDelivery } from './taskDispatcher.js';

export interface TerminalTaskDeliveryDeps {
  store: AgentStateStore;
  runtime: AgentRuntime;
  ptyManager: TerminalSessions;
  provider: HookProvider;
  /** The host's own Directories (standalone: the one it was started from). */
  hostDirectories: () => HostDirectoryEntry[];
  /** The host's skip-permissions posture, read at each launch. */
  bypassPermissions: () => boolean;
}

/** Where an agent wearing `palette` is launched: the first Directory that lists the
 *  character among its defaults, else the server's own directory. */
export function directoryForCharacter(
  palette: number,
  hostDirectories: HostDirectoryEntry[],
): string | undefined {
  return listDirectories(hostDirectories).find((d) => d.characters?.includes(palette))?.path;
}

export function terminalTaskDelivery(deps: TerminalTaskDeliveryDeps): TaskDelivery {
  const { ptyManager } = deps;
  const live = (agentId: number) => {
    const session = ptyManager.get(agentId);
    return session && !session.hasExited ? session : undefined;
  };
  return {
    canDeliver: (agentId) => live(agentId) !== undefined,
    deliver: (agentId, prompt) => {
      const session = live(agentId);
      if (!session) return;
      session.write(pastedText(prompt));
      setTimeout(() => live(agentId)?.write('\r'), TASK_PROMPT_SUBMIT_DELAY_MS);
    },
    isAsleep: (agentId) => deps.store.get(agentId)?.asleep === true,
    wake: (agentId, prompt) =>
      wakeAgent(
        { store: deps.store, runtime: deps.runtime, ptyManager, provider: deps.provider },
        agentId,
        { prompt, bypassPermissions: deps.bypassPermissions() },
      ),
    launch: (palette, prompt) => {
      if (!ptyManager.isAvailable()) return null;
      return launchStandaloneAgent(
        { store: deps.store, runtime: deps.runtime, ptyManager, provider: deps.provider },
        {
          directoryPath: directoryForCharacter(palette, deps.hostDirectories()),
          bypassPermissions: deps.bypassPermissions(),
          palette,
          prompt,
        },
      );
    },
  };
}
