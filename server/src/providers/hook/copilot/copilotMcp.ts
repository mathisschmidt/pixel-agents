/**
 * Copilot CLI's own user-scope MCP servers (the office's GLOBAL ones): read from
 * `mcp-config.json`, written only through `copilot mcp add` / `remove`.
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { isRecord } from '../../../../../core/src/isRecord.js';
import type { UserMcpRegistry } from '../../../../../core/src/provider.js';
import { CLAUDE_MCP_COMMAND_TIMEOUT_MS } from '../../../constants.js';
import { copilotHome } from './constants.js';

function runCopilot(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      'copilot',
      args,
      { timeout: CLAUDE_MCP_COMMAND_TIMEOUT_MS, cwd: os.homedir() },
      (err, stdout, stderr) => {
        if (!err) return resolve();
        const said = `${stderr}\n${stdout}`.trim().split('\n').filter(Boolean).slice(-2).join(' ');
        const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
        reject(new Error(missing ? 'The copilot command was not found.' : said || err.message));
      },
    );
  });
}

const pairs = (value: unknown): [string, string][] =>
  isRecord(value) ? Object.entries(value).map(([k, v]) => [k, String(v)]) : [];

/** `copilot mcp add` for a server in the office's shape (Claude's: command/args/env, or
 *  type/url/headers). Everything after `--` is the server's own command line. */
export function copilotMcpAddArgs(name: string, config: Record<string, unknown>): string[] {
  if (typeof config.url === 'string') {
    const headers = pairs(config.headers).flatMap(([k, v]) => ['--header', `${k}: ${v}`]);
    const transport = config.type === 'sse' ? 'sse' : 'http';
    return ['mcp', 'add', '--transport', transport, ...headers, name, config.url];
  }
  const env = pairs(config.env).flatMap(([k, v]) => ['--env', `${k}=${v}`]);
  const args = Array.isArray(config.args) ? config.args.map(String) : [];
  return ['mcp', 'add', ...env, name, '--', String(config.command), ...args];
}

export const copilotUserMcps: UserMcpRegistry = {
  label: 'GitHub Copilot CLI',
  list() {
    try {
      const raw: unknown = JSON.parse(
        fs.readFileSync(path.join(copilotHome(), 'mcp-config.json'), 'utf-8'),
      );
      return isRecord(raw) && isRecord(raw.mcpServers) ? raw.mcpServers : {};
    } catch {
      return {};
    }
  },
  async add(name, config) {
    if (name in copilotUserMcps.list()) await runCopilot(['mcp', 'remove', name]);
    await runCopilot(copilotMcpAddArgs(name, config));
  },
  remove: (name) => runCopilot(['mcp', 'remove', name]),
};
