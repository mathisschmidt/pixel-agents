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
import type { ExternalMcp, UserMcpRegistry } from '../../../../../core/src/provider.js';
import { CLAUDE_MCP_COMMAND_TIMEOUT_MS, CLAUDE_MCP_LIST_TIMEOUT_MS } from '../../../constants.js';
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

/** Run `claude <args>`: what it printed; rejects with the last lines it printed. */
function runClaude(args: string[], timeout = CLAUDE_MCP_COMMAND_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'claude',
      args,
      { timeout, env: commandEnv(), cwd: os.homedir() },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        const said = `${stderr}\n${stdout}`.trim().split('\n').filter(Boolean).slice(-2).join(' ');
        const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
        reject(new Error(missing ? 'The claude command was not found.' : said || err.message));
      },
    );
  });
}

/** Where the CLI got a server from, by the name it gives it. */
function sourceOf(name: string): string {
  if (name.startsWith('claude.ai ')) return 'claude.ai';
  if (name.startsWith('plugin:')) return 'plugin';
  return 'project';
}

/** How the CLI says a server answered (`✔ Connected`, `! Needs authentication`, ...). */
function healthOf(status: string): Pick<ExternalMcp, 'health' | 'message'> {
  if (/connected/i.test(status) && !/not |dis/i.test(status)) return { health: 'ok' };
  if (/auth/i.test(status)) return { health: 'auth' };
  if (/fail|error|✘/i.test(status)) return { health: 'error', message: status };
  return { health: 'unknown', ...(status ? { message: status } : {}) };
}

/**
 * The servers `claude mcp list` prints, one per line: `<name>: <command or URL> - <status>`
 * (a URL's transport in brackets when it is not the default). The names hold spaces and
 * colons ("claude.ai Gmail", "plugin:medusa-dev:MedusaDocs"), so the name ends at the first
 * ": " and the status begins at the last " - ". Lines of any other shape (the header) are
 * skipped, so a changed format gives fewer servers, never a wrong one.
 */
export function parseClaudeMcpList(output: string): ExternalMcp[] {
  const out: ExternalMcp[] = [];
  for (const line of output.split('\n')) {
    const nameEnd = line.indexOf(': ');
    const statusAt = line.lastIndexOf(' - ');
    if (nameEnd <= 0 || statusAt <= nameEnd) continue;
    const name = line.slice(0, nameEnd).trim();
    const status = line.slice(statusAt + 3).trim();
    // A local server's line has a bare "-" before the status: not part of its command.
    const target = line
      .slice(nameEnd + 2, statusAt)
      .replace(/\s+-$/, '')
      .trim();
    if (!name || !target) continue;
    const remote = /^(https?:\/\/\S+)(?:\s+\((\w+)\))?$/i.exec(target);
    const config: Record<string, unknown> = remote
      ? { type: remote[2]?.toLowerCase() === 'sse' ? 'sse' : 'http', url: remote[1] }
      : { command: target.split(/\s+/)[0], args: target.split(/\s+/).slice(1) };
    if (!remote && (config.args as string[]).length === 0) delete config.args;
    out.push({ name, source: sourceOf(name), config, ...healthOf(status) });
  }
  return out;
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
    runClaude(['mcp', 'add-json', name, JSON.stringify(config), '--scope', 'user']).then(() => {}),
  remove: (name) => runClaude(['mcp', 'remove', name, '--scope', 'user']).then(() => {}),
  // Everything the CLI has beyond its user scope: `claude mcp list` is the one place that
  // knows the account's connectors (claude.ai keeps those, not ~/.claude.json) and checks them.
  listExternal: async () => {
    const userScope = new Set(Object.keys(claudeUserMcps.list()));
    const listed = parseClaudeMcpList(await runClaude(['mcp', 'list'], CLAUDE_MCP_LIST_TIMEOUT_MS));
    return listed.filter((s) => !userScope.has(s.name));
  },
};
