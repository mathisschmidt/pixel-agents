/**
 * Where Pixel Agents keeps its data: the layout, the cast, the task board, the skills, the
 * settings and saved agents. `~/.pixel-agents` unless PIXEL_AGENTS_DATA_DIR names another
 * folder (the CLI's `--data-dir` sets it; VS Code reads it from its environment).
 *
 * Only the data moves. What the machine's hook and status line scripts rely on stays in
 * `~/.pixel-agents` whatever this says: the scripts themselves (hooks/), the server registry
 * they find servers through (server.json, servers/), the standalone token and the PTY host's
 * socket.
 */

import * as os from 'os';
import * as path from 'path';

import { DATA_DIR_ENV, PIXEL_AGENTS_DIR } from './constants.js';

/** A folder as typed: `~` and `~/…` are the home folder; relative to `base`. */
export function resolveDataDir(raw: string, base = process.cwd()): string {
  const trimmed = raw.trim();
  const expanded =
    trimmed === '~'
      ? os.homedir()
      : trimmed.startsWith('~/') || trimmed.startsWith('~\\')
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed;
  return path.resolve(base, expanded);
}

/** The data folder (read on every call: the tests and the CLI set it at run time). */
export function dataDir(): string {
  const custom = process.env[DATA_DIR_ENV]?.trim();
  return custom ? resolveDataDir(custom) : path.join(os.homedir(), PIXEL_AGENTS_DIR);
}

/** A file or folder in the data folder. */
export const dataPath = (...parts: string[]): string => path.join(dataDir(), ...parts);
