/**
 * The task command (bundled to dist/hooks/pixel-agents-task.js): how an agent, the task
 * writer first, puts tasks on the board. It talks to one live Pixel Agents server (every
 * server on the host shares ~/.pixel-agents/tasks.json, so any one will do) over the
 * Bearer-authenticated /api/tasks route, found through the same registry the hook script
 * uses.
 *
 *   node pixel-agents-task.js add --title "<title>" [--details "<details>"] [--role "<role>"]
 *   node pixel-agents-task.js list
 *
 * Unlike the hook script it reports failures (exit code 1, a line on stderr): the agent that
 * runs it must know whether its task landed.
 */

import * as http from 'http';

import type { Task } from '../../../../core/src/messages.js';
import { TASKS_API_PATH } from '../../constants.js';
import { liveServers } from '../../providers/hook/claude/hooks/serverRegistry.js';
import type { ServerTarget } from '../../serverConfig.js';

const USAGE = `Usage:
  pixel-agents-task add --title "<title>" [--details "<details>"] [--role "<role>"]
  pixel-agents-task list`;
const REQUEST_TIMEOUT_MS = 5000;

/** `--name value` pairs after the command. */
function options(args: string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--') && i + 1 < args.length) found.set(arg.slice(2), args[++i]);
  }
  return found;
}

function request(
  server: ServerTarget,
  method: 'GET' | 'POST',
  body?: unknown,
): Promise<{ status: number; data: unknown }> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: server.port,
        path: TASKS_API_PATH,
        method,
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          Authorization: `Bearer ${server.token}`,
          ...(payload
            ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
            : {}),
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf-8');
        res.on('data', (chunk: string) => (text += chunk));
        res.on('end', () => {
          let data: unknown = text;
          try {
            data = JSON.parse(text);
          } catch {
            // keep the text
          }
          resolve({ status: res.statusCode ?? 0, data });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end(payload);
  });
}

function fail(message: string): never {
  process.stderr.write(`pixel-agents-task: ${message}\n`);
  process.exit(1);
}

function describe(task: Task): string {
  const role = task.role ? ` [${task.role}]` : '';
  return `${task.state.padEnd(7)} ${task.title}${role}`;
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command !== 'add' && command !== 'list') fail(`unknown command\n${USAGE}`);
  const server = liveServers(() => {}, 'task')?.[0];
  if (!server) fail('no Pixel Agents server is running on this machine.');

  if (command === 'list') {
    const { status, data } = await request(server, 'GET');
    const tasks = (data as { tasks?: Task[] }).tasks;
    if (status !== 200 || !Array.isArray(tasks)) fail(`the server answered ${status}`);
    process.stdout.write(
      tasks.length ? `${tasks.map(describe).join('\n')}\n` : 'The board is empty.\n',
    );
    return;
  }

  const opts = options(rest);
  const title = opts.get('title')?.trim();
  if (!title) fail(`add needs --title\n${USAGE}`);
  const { status, data } = await request(server, 'POST', {
    title,
    details: opts.get('details'),
    role: opts.get('role'),
  });
  const task = (data as { task?: Task }).task;
  if (status !== 200 || !task) {
    const reason = (data as { error?: string }).error ?? `the server answered ${status}`;
    fail(reason);
  }
  process.stdout.write(`Added to the board: ${describe(task)}\n`);
}

main().catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)));
