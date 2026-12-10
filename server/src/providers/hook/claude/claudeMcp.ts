/**
 * Claude Code's own user-scope MCP servers: the office's GLOBAL servers. Claude Code keeps
 * them in ~/.claude.json (top-level `mcpServers`), so every Claude session has them, one
 * opened in any terminal outside the office too.
 *
 * Read from the file, written ONLY through Claude Code's own commands (`claude mcp add-json
 * --scope user`, `claude mcp remove --scope user`): ~/.claude.json is Claude Code's state
 * file, rewritten by every running session, so the office never edits it itself.
 */

import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { isRecord } from '../../../../../core/src/isRecord.js';
import type { UserMcpRegistry } from '../../../../../core/src/provider.js';
import { CLAUDE_MCP_COMMAND_TIMEOUT_MS } from '../../../constants.js';
import { isInheritedClaudeSessionEnv } from './sessionEnv.js';

/** Claude Code's state file, holding the user-scope `mcpServers`. */
export function claudeStateFile(): string {
  return path.join(os.homedir(), '.claude.json');
}

/** The environment a `claude mcp` command runs in: ours, without the markers of a Claude
 *  session the server may have been started from. */
function commandEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !isInheritedClaudeSessionEnv(key)) env[key] = value;
  }
  return env;
}

/** Run `claude <args>`; rejects with the last lines it printed. */
function runClaude(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      'claude',
      args,
      { timeout: CLAUDE_MCP_COMMAND_TIMEOUT_MS, env: commandEnv(), cwd: os.homedir() },
      (err, stdout, stderr) => {
        if (!err) return resolve();
        const said = `${stderr}\n${stdout}`.trim().split('\n').filter(Boolean).slice(-2).join(' ');
        const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
        reject(new Error(missing ? 'The claude command was not found.' : said || err.message));
      },
    );
  });
}

export const claudeUserMcps: UserMcpRegistry = {
  label: 'Claude Code',
  list() {
    try {
      const state: unknown = JSON.parse(fs.readFileSync(claudeStateFile(), 'utf-8'));
      return isRecord(state) && isRecord(state.mcpServers) ? state.mcpServers : {};
    } catch {
      return {};
    }
  },
  add: (name, config) =>
    runClaude(['mcp', 'add-json', name, JSON.stringify(config), '--scope', 'user']),
  remove: (name) => runClaude(['mcp', 'remove', name, '--scope', 'user']),
};
