import * as os from 'os';
import * as path from 'path';

/** The hook events Pixel Agents asks Copilot CLI for (camelCase names: the payload then names
 *  neither its event nor, in older builds, uses snake_case; the hook script adds the event). */
export const COPILOT_HOOK_EVENTS = [
  'sessionStart',
  'sessionEnd',
  'preToolUse',
  'postToolUse',
  'notification',
  'agentStop',
] as const;

/** The file we author in Copilot's user-level hooks folder: ours alone, never merged into one the user wrote. */
export const COPILOT_HOOKS_FILE_NAME = 'pixel-agents.json';

/** Copilot's own folder: COPILOT_HOME when set, else ~/.copilot. */
export function copilotHome(): string {
  return process.env['COPILOT_HOME'] || path.join(os.homedir(), '.copilot');
}

export const COPILOT_TERMINAL_NAME_PREFIX = 'Copilot';

/** Seconds Copilot waits on a hook before letting the tool call go on (timeouts fail open). */
export const COPILOT_HOOK_TIMEOUT_SEC = 5;

/** Copilot's runtime tool names that spawn a sub-task. */
export const COPILOT_SUBAGENT_TOOLS: ReadonlySet<string> = new Set(['task']);
