/**
 * Standalone's TaskDelivery: an agent's task is typed into the PTY this server runs it in;
 * a task no free agent takes wakes a sleeping agent of its role (its session resumed in a new
 * PTY, starting on the task) or launches a character of it no agent wears, in that
 * character's Directory. The paste and the Enter go apart (TASK_PROMPT_SUBMIT_DELAY_MS), so the
 * TUI has read the whole paste before it submits it.
 */

import { charactersForRole, directoryOf } from '../../../core/src/characterDirectories.js';
import type { HookProvider } from '../../../core/src/provider.js';
import type { Roles } from '../../../core/src/tasks.js';
import type { AgentRuntime } from '../agentRuntime.js';
import type { AgentStateStore } from '../agentStateStore.js';
import { getCharacterProfiles } from '../characterProfilesStore.js';
import { TASK_PROMPT_SUBMIT_DELAY_MS } from '../constants.js';
import { type HostDirectoryEntry, normalizeDirectoryPath } from '../directories.js';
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

/**
 * Where an agent wearing `palette` is launched for a task needing `needs` (a role, or a
 * ticket's labels): the character's Directory; for a global character, the one Directory every
 * attached character fitting the task belongs to, when they all belong to one; else the
 * server's own directory (undefined).
 */
export function directoryForCharacter(palette: number, needs: Roles): string | undefined {
  const profiles = getCharacterProfiles();
  const own = directoryOf(profiles[palette]);
  if (own !== undefined) return own;
  const homes = new Map<string, string>();
  for (const p of charactersForRole(profiles, needs)) {
    const home = directoryOf(profiles[p]);
    if (home !== undefined) homes.set(normalizeDirectoryPath(home), home);
  }
  return homes.size === 1 ? [...homes.values()][0] : undefined;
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
    launch: (palette, prompt, needs) => {
      if (!ptyManager.isAvailable()) return null;
      return launchStandaloneAgent(
        { store: deps.store, runtime: deps.runtime, ptyManager, provider: deps.provider },
        {
          directoryPath: directoryForCharacter(palette, needs),
          bypassPermissions: deps.bypassPermissions(),
          palette,
          prompt,
        },
      );
    },
  };
}
