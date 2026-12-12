/**
 * Copilot CLI's sessions on disk: one folder per session, `session-state/<id>/`, holding
 * `events.jsonl` (what happened, one event per line) and `workspace.yaml` (its cwd and name).
 * Status comes from hooks; these files give conversations, their titles, context and tokens.
 */
import * as fs from 'fs';
import * as path from 'path';

import { isRecord } from '../../../../../core/src/isRecord.js';
import type { SessionFiles } from '../../../../../core/src/provider.js';
import { pathsMatch } from '../../../pathKey.js';
import { copilotHome } from './constants.js';

const EVENTS_FILE = 'events.jsonl';
const WORKSPACE_FILE = 'workspace.yaml';
const SESSION_DIR_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function copilotSessionRoot(): string {
  return path.join(copilotHome(), 'session-state');
}

/** A top-level scalar of workspace.yaml, unquoted. */
function workspaceValue(sessionDir: string, key: string): string | undefined {
  let text: string;
  try {
    text = fs.readFileSync(path.join(sessionDir, WORKSPACE_FILE), 'utf-8');
  } catch {
    return undefined;
  }
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line.startsWith(`${key}:`));
  if (at < 0) return undefined;
  let value = lines[at].slice(key.length + 1).trim();
  // A block scalar (`name: |-`): its first line.
  if (/^[|>][+-]?$/.test(value)) value = (lines[at + 1] ?? '').trim();
  else if (value.startsWith("'")) value = value.slice(1, -1).replace(/''/g, "'");
  else if (value.startsWith('"')) value = value.slice(1, -1).replace(/\\(.)/g, '$1');
  return value || undefined;
}

export function copilotConversationTitle(file: string): string | undefined {
  return workspaceValue(path.dirname(file), 'name');
}

/** Delete a session: its whole folder, only ever one of `session-state/<uuid>/`. */
export function deleteCopilotConversation(file: string): void {
  const dir = path.dirname(file);
  if (path.dirname(dir) !== copilotSessionRoot() || !SESSION_DIR_PATTERN.test(path.basename(dir))) {
    throw new Error(`Not a Copilot session: ${file}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Every session folder that has events, with the cwd it ran in. */
function sessions(): { file: string; cwd: string; mtimeMs: number }[] {
  const root = copilotSessionRoot();
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    if (!SESSION_DIR_PATTERN.test(name)) return [];
    const file = path.join(root, name, EVENTS_FILE);
    const cwd = workspaceValue(path.join(root, name), 'cwd');
    if (!cwd) return [];
    try {
      return [{ file, cwd, mtimeMs: fs.statSync(file).mtimeMs }];
    } catch {
      return [];
    }
  });
}

const count = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0);

/** A model call's usage, in the shape the office reads tokens from. `inputTokens` counts the
 *  cached ones too, so they are taken out of it. A sub-agent's call is a sidechain. */
function usageRecord(record: unknown): unknown {
  if (!isRecord(record) || record.type !== 'session.usage_record' || !isRecord(record.data)) {
    return null;
  }
  const usage = record.data.usage;
  if (!isRecord(usage)) return null;
  const cacheRead = count(usage.cacheReadTokens);
  const cacheWrite = count(usage.cacheWriteTokens);
  return {
    type: 'assistant',
    timestamp: record.timestamp,
    isSidechain: typeof record.agentId === 'string',
    message: {
      id: typeof record.id === 'string' ? record.id : undefined,
      model: usage.model,
      usage: {
        input_tokens: Math.max(count(usage.inputTokens) - cacheRead - cacheWrite, 0),
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: cacheWrite,
        output_tokens: count(usage.outputTokens),
      },
    },
  };
}

export const copilotSessionFiles: SessionFiles = {
  file: (sessionDir, sessionId) => path.join(sessionDir, sessionId, EVENTS_FILE),
  sessionId: (file) => path.basename(path.dirname(file)),
  list: (directoryPath) =>
    sessions()
      .filter((s) => pathsMatch(s.cwd, directoryPath))
      .map((s) => s.file),
  recentDirectories: () => sessions().map((s) => ({ cwd: s.cwd, lastActive: s.mtimeMs })),
  usageRecord,
};
