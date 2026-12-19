/**
 * The task command (bundled to dist/hooks/pixel-agents-task.js): how an agent, the task
 * writer first, puts tasks on the board, and how an agent reads the ticket it works and
 * comments on it. It talks to one live Pixel Agents server (every server on the host shares
 * ~/.pixel-agents/tasks.json, so any one will do) over the Bearer-authenticated /api/tasks
 * routes, found through the same registry the hook script uses.
 *
 *   node pixel-agents-task.js add --title "<title>" [--details "<details>"] [--role "<role>"]
 *   node pixel-agents-task.js list
 *   node pixel-agents-task.js ticket                    the caller's ticket, with its comments
 *   node pixel-agents-task.js comment --body "<text>"   a comment on the caller's ticket
 *
 * `ticket` and `comment` act for the agent whose terminal runs them (PIXEL_AGENTS_AGENT_ID,
 * set by the office in every agent's terminal); the office makes the Linear call, so its key
 * never reaches the agent. That keeps an agent to its own ticket in normal use; it is no wall
 * between agents, which run as the same user.
 *
 * Unlike the hook script it reports failures (exit code 1, a line on stderr): the agent that
 * runs it must know whether its task landed.
 */

import * as http from 'http';

import type { Task } from '../../../../core/src/messages.js';
import { AGENT_ID_ENV, TASK_AGENT_API_PATH, TASKS_API_PATH } from '../../constants.js';
import { liveServers } from '../../providers/hook/claude/hooks/serverRegistry.js';
import type { ServerTarget } from '../../serverConfig.js';

const USAGE = `Usage:
  pixel-agents-task add --title "<title>" [--details "<details>"] [--role "<role>"]
  pixel-agents-task list
  pixel-agents-task ticket
  pixel-agents-task comment --body "<text>"`;
const COMMANDS = ['add', 'list', 'ticket', 'comment'];
/** How the task command names a column (Linear's names on a Linear board). */
const COLUMN = { todo: 'Todo', doing: 'In Progress', waiting: 'Blocked', done: 'Done' } as const;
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
  path = TASKS_API_PATH,
): Promise<{ status: number; data: unknown }> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: server.port,
        path,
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

/** The agent this terminal is, from the office's PIXEL_AGENTS_AGENT_ID. */
function callerAgentId(): number {
  const raw = process.env[AGENT_ID_ENV] ?? '';
  if (!/^\d{1,9}$/.test(raw)) {
    fail(`run this from an agent's terminal in the office (${AGENT_ID_ENV} is not set).`);
  }
  return Number.parseInt(raw, 10);
}

function errorOf(data: unknown, status: number): string {
  return (data as { error?: string } | null)?.error ?? `the server answered ${status}`;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

/** The caller's ticket, as text for an agent to read. */
async function showTicket(server: ServerTarget): Promise<void> {
  const id = callerAgentId();
  const { status, data } = await request(server, 'GET', undefined, `${TASK_AGENT_API_PATH}/${id}`);
  const view = data as {
    task?: Task;
    comments?: { author: string; body: string; createdAt: number }[];
  };
  if (status !== 200 || !view.task) fail(errorOf(data, status));
  const { task } = view;
  const labels = task.labels ?? (task.role ? [task.role] : []);
  const lines = [
    [task.ref ?? task.id, COLUMN[task.state], labels.join(', ') || 'no label'].join(' · '),
    task.title,
    ...(task.url ? [task.url] : []),
    '',
    task.details.trim() || '(no description)',
  ];
  const comments = view.comments ?? [];
  lines.push('', comments.length ? `Comments (${comments.length}):` : 'No comments.');
  for (const c of comments) {
    lines.push(`— ${c.author}, ${day(c.createdAt)}`, ...c.body.split('\n').map((l) => `  ${l}`));
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}

/** A comment on the caller's ticket. */
async function addComment(server: ServerTarget, rest: string[]): Promise<void> {
  const id = callerAgentId();
  const body = options(rest).get('body')?.trim();
  if (!body) fail(`comment needs --body\n${USAGE}`);
  const { status, data } = await request(
    server,
    'POST',
    { body },
    `${TASK_AGENT_API_PATH}/${id}/comments`,
  );
  const answer = data as { task?: Task; url?: string };
  if (status !== 200 || !answer.task) fail(errorOf(data, status));
  const where = answer.task.ref ?? answer.task.id;
  process.stdout.write(`Comment added to ${where}${answer.url ? `: ${answer.url}` : ''}\n`);
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (!COMMANDS.includes(command)) fail(`unknown command\n${USAGE}`);
  if (command === 'ticket' || command === 'comment') callerAgentId(); // the clearer error first
  const server = liveServers(() => {}, 'task')?.[0];
  if (!server) fail('no Pixel Agents server is running on this machine.');

  if (command === 'ticket') return showTicket(server);
  if (command === 'comment') return addComment(server, rest);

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
