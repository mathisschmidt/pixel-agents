import type { HookProvider } from '../../../core/src/provider.js';
import {
  AGENT_ID_ENV,
  LINEAR_API_KEY_ENV,
  TERMINAL_DEFAULT_LANG,
  TERMINAL_TERM_NAME,
} from '../constants.js';

/** Variables never handed down to an agent's terminal: the office's own secrets, and the
 *  agent id a server started inside an agent's terminal would otherwise lend every agent. */
const OFFICE_ONLY_ENV: ReadonlySet<string> = new Set([LINEAR_API_KEY_ENV, AGENT_ID_ENV]);

/**
 * The environment a terminal runs with: the one asked for, with TERM set
 * and, when it names no locale (LC_ALL, LC_CTYPE or LANG), a UTF-8 one.
 * Terminal.app and iTerm set LANG the same way; a locale the user chose,
 * UTF-8 or not, is left alone.
 */
export function terminalEnv(env: Readonly<Record<string, string>>): Record<string, string> {
  const hasLocale = ['LC_ALL', 'LC_CTYPE', 'LANG'].some((key) => !!env[key]);
  return {
    ...env,
    ...(hasLocale ? {} : { LANG: TERMINAL_DEFAULT_LANG }),
    TERM: TERMINAL_TERM_NAME,
  };
}

/** This process's env as plain strings (process.env is `string | undefined`-valued,
 *  a PTY env all-strings): what an agent's terminal runs with, under its own
 *  variables. Built here, by the server, so a PTY host started long ago by an
 *  older server never lends its own. Without the provider's session markers
 *  (`isInheritedSessionEnv`): a server started inside a CLI session would
 *  otherwise make every agent it launches a child of that session. */
export function inheritedEnv(
  provider: Pick<HookProvider, 'isInheritedSessionEnv'>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || provider.isInheritedSessionEnv?.(key)) continue;
    if (OFFICE_ONLY_ENV.has(key)) continue; // the office's secrets, not the agents'
    env[key] = value;
  }
  return env;
}

/** The environment agent `agentId`'s terminal runs with: this process's (inheritedEnv), the
 *  launch command's own, and the agent's id, by which the task command finds its ticket. */
export function agentTerminalEnv(
  provider: Pick<HookProvider, 'isInheritedSessionEnv'>,
  launchEnv: Readonly<Record<string, string>> | undefined,
  agentId: number,
): Record<string, string> {
  return terminalEnv({ ...inheritedEnv(provider), ...launchEnv, [AGENT_ID_ENV]: String(agentId) });
}

/** The same markers for a host that hands a terminal only overrides (VS Code's
 *  createTerminal `env`, where null unsets a variable the host would pass on). */
export function sessionMarkersUnset(
  provider: Pick<HookProvider, 'isInheritedSessionEnv'>,
  env: Readonly<Record<string, string | undefined>>,
): Record<string, null> {
  const unset: Record<string, null> = {};
  for (const key of Object.keys(env)) {
    if (provider.isInheritedSessionEnv?.(key)) unset[key] = null;
  }
  return unset;
}
