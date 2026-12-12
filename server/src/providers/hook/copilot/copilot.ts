import * as path from 'path';

import type { AgentEvent, HookProvider, LaunchBrief } from '../../../../../core/src/provider.js';
import {
  BASH_COMMAND_DISPLAY_MAX_LENGTH,
  TASK_DESCRIPTION_DISPLAY_MAX_LENGTH,
} from '../../../constants.js';
import { COPILOT_CONSENT_DISCLOSURE, COPILOT_CONSENT_HEADLINE } from './consentCopy.js';
import { COPILOT_SUBAGENT_TOOLS, COPILOT_TERMINAL_NAME_PREFIX } from './constants.js';
import {
  areCopilotHooksInstalled,
  installCopilotHooks,
  uninstallCopilotHooks,
} from './copilotHooks.js';
import { copilotUserMcps } from './copilotMcp.js';
import { copilotUsageBridge } from './copilotUsage.js';
import {
  copilotConversationTitle,
  copilotSessionFiles,
  copilotSessionRoot,
  deleteCopilotConversation,
} from './sessions.js';

/**
 * GitHub Copilot CLI as a hook provider. What an agent shows (status, tools, Done) comes from
 * hooks; its session folder gives conversations, context and tokens (see sessions.ts). What
 * Copilot has no equivalent of (Teammates) is left out, not faked. Its tool
 * names are its runtime's: bash, view, edit, grep...
 */

/** Tool arguments arrive as an object or as a JSON string, by build. */
function toolInput(raw: unknown): Record<string, unknown> {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const pick = (raw: Record<string, unknown>, ...keys: string[]): unknown =>
  keys.map((k) => raw[k]).find((v) => v !== undefined);

/** The single Copilot-specific normalization boundary: camelCase payloads (the hook script adds
 *  `hook_event_name` and `session_id`), and the snake_case ones a PascalCase event name gets. */
function normalizeHookEvent(
  raw: Record<string, unknown>,
): { sessionId: string; event: AgentEvent } | null {
  const eventName = raw.hook_event_name;
  const sessionId = raw.session_id;
  if (typeof eventName !== 'string' || typeof sessionId !== 'string') return null;
  // A sub-agent's own events carry its id as the session: the office shows it through the
  // parent's `task` call, so they are dropped here.
  if (raw.parentAgentId !== undefined) return null;
  const cwd = pick(raw, 'cwd');
  const callId = pick(raw, 'toolCallId', 'tool_call_id');

  switch (eventName.charAt(0).toLowerCase() + eventName.slice(1)) {
    case 'sessionStart':
      return {
        sessionId,
        event: {
          kind: 'sessionStart',
          source: typeof raw.source === 'string' ? raw.source : undefined,
          cwd: typeof cwd === 'string' ? cwd : undefined,
        },
      };
    case 'sessionEnd':
      return {
        sessionId,
        event: {
          kind: 'sessionEnd',
          reason: typeof raw.reason === 'string' ? raw.reason : undefined,
        },
      };
    case 'preToolUse': {
      const toolName = pick(raw, 'toolName', 'tool_name');
      return {
        sessionId,
        event: {
          kind: 'toolStart',
          toolId: typeof callId === 'string' ? callId : `hook-${Date.now()}`,
          toolName: typeof toolName === 'string' ? toolName : '',
          input: toolInput(pick(raw, 'toolArgs', 'tool_input')),
        },
      };
    }
    case 'postToolUse':
      return {
        sessionId,
        event: { kind: 'toolEnd', toolId: typeof callId === 'string' ? callId : 'current' },
      };
    case 'notification':
      return raw.notification_type === 'permission_prompt'
        ? { sessionId, event: { kind: 'permissionRequest' } }
        : null;
    case 'agentStop':
    case 'stop':
      return { sessionId, event: { kind: 'turnEnd' } };
    default:
      return null;
  }
}

const base = (p: unknown) => (typeof p === 'string' ? path.basename(p) : '');
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

function formatToolStatus(toolName: string, input?: unknown): string {
  const inp = (input ?? {}) as Record<string, unknown>;
  switch (toolName) {
    case 'bash':
    case 'powershell':
      return `Running: ${clip(typeof inp.command === 'string' ? inp.command : '', BASH_COMMAND_DISPLAY_MAX_LENGTH)}`;
    case 'view':
      return `Reading ${base(inp.path)}`;
    case 'create':
      return `Writing ${base(inp.path)}`;
    case 'edit':
    case 'str_replace_editor':
    case 'apply_patch':
      return `Editing ${base(inp.path)}`;
    case 'glob':
      return 'Searching files';
    case 'grep':
    case 'rg':
      return 'Searching code';
    case 'web_fetch':
      return 'Fetching web content';
    case 'web_search':
      return 'Searching the web';
    case 'ask_user':
      return 'Waiting for your answer';
    case 'task': {
      const desc = typeof inp.description === 'string' ? inp.description : '';
      return desc
        ? `Subtask: ${clip(desc, TASK_DESCRIPTION_DISPLAY_MAX_LENGTH)}`
        : 'Running subtask';
    }
    default:
      return `Using ${toolName}`;
  }
}

function getSessionDirs(): string[] {
  return [copilotSessionRoot()];
}

/**
 * `--session-id` names a new session, `--resume=` continues one, `--plugin-dir` loads the
 * character's skills. No flag appends a system prompt: a brief becomes the first prompt.
 */
function buildLaunchCommand(
  sessionId: string,
  cwd: string,
  opts?: {
    bypassPermissions?: boolean;
    resume?: boolean;
    brief?: LaunchBrief;
    prompt?: string;
    skillsDir?: string;
    mcpConfig?: string;
  },
): { command: string; args: string[]; env?: Record<string, string> } {
  const args = [opts?.resume ? `--resume=${sessionId}` : `--session-id=${sessionId}`];
  if (opts?.bypassPermissions) args.push('--allow-all-tools');
  for (const command of opts?.brief?.allowedCommands ?? []) {
    args.push('--allow-tool', `shell(${command}:*)`);
  }
  if (opts?.skillsDir) args.push('--plugin-dir', opts.skillsDir);
  if (opts?.mcpConfig) args.push('--additional-mcp-config', `@${opts.mcpConfig}`);
  const prompt = [opts?.brief?.instructions, opts?.prompt].filter(Boolean).join('\n\n');
  if (prompt) args.push('-i', prompt);
  return { command: 'copilot', args, env: { PWD: cwd } };
}

export const copilotProvider: HookProvider = {
  kind: 'hook',
  id: 'copilot',
  displayName: 'GitHub Copilot CLI',
  protocolVersion: 1,

  normalizeHookEvent,

  installHooks: async () => installCopilotHooks(),
  uninstallHooks: async () => uninstallCopilotHooks(),
  areHooksInstalled: async () => areCopilotHooksInstalled(),
  consentDisclosure: () => ({
    headline: COPILOT_CONSENT_HEADLINE,
    disclosure: COPILOT_CONSENT_DISCLOSURE,
  }),

  formatToolStatus,
  permissionExemptTools: new Set(['task', 'ask_user']),
  subagentToolNames: COPILOT_SUBAGENT_TOOLS,
  readingTools: new Set(['view', 'grep', 'rg', 'glob', 'web_fetch', 'web_search']),
  terminalNamePrefix: COPILOT_TERMINAL_NAME_PREFIX,

  getSessionDirs,
  sessionFiles: copilotSessionFiles,
  buildLaunchCommand,
  conversationTitle: copilotConversationTitle,
  deleteConversation: deleteCopilotConversation,
  userMcps: copilotUserMcps,
  usageBridge: copilotUsageBridge,
};
