/**
 * Install / uninstall Pixel Agents' hooks for Copilot CLI: one file, `hooks/pixel-agents.json` in
 * Copilot's own folder, which this provider authors and nothing else writes. Copilot merges every
 * file of that folder, so the user's own hooks stay where they are and are never rewritten. A user
 * who added entries to OUR file keeps them: uninstall removes only our commands.
 */

import * as fs from 'fs';
import * as path from 'path';

import { bundledScriptPath } from '../claude/bundledScripts.js';
import { CLAUDE_HOOK_SCRIPT_NAME } from '../claude/constants.js';
import {
  COPILOT_HOOK_EVENTS,
  COPILOT_HOOK_TIMEOUT_SEC,
  COPILOT_HOOKS_FILE_NAME,
  copilotHome,
} from './constants.js';

interface CopilotHookCommand {
  type?: string;
  command?: string;
  bash?: string;
  powershell?: string;
  [key: string]: unknown;
}
interface CopilotHooksFile {
  version?: number;
  hooks?: Record<string, CopilotHookCommand[]>;
  [key: string]: unknown;
}

export function copilotHooksFile(): string {
  return path.join(copilotHome(), 'hooks', COPILOT_HOOKS_FILE_NAME);
}

/** The command Copilot runs for one event: the shared hook script, told its provider and event. */
function commandFor(event: string): string {
  return `node "${bundledScriptPath(CLAUDE_HOOK_SCRIPT_NAME)}" copilot ${event}`;
}

/** Whether a hook entry runs our script for Copilot (any path to it: it moves between homes). */
function isOurs(entry: CopilotHookCommand): boolean {
  const command = entry.command ?? entry.bash ?? entry.powershell;
  return (
    typeof command === 'string' &&
    command.includes(CLAUDE_HOOK_SCRIPT_NAME) &&
    / copilot [A-Za-z]+\s*$/.test(command)
  );
}

/** The file as parsed, null when absent; throws on a file that is not a JSON object (never overwritten). */
function readHooksFile(file: string): CopilotHooksFile | null {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${file} is not a JSON object — fix or remove it`);
  }
  return parsed as CopilotHooksFile;
}

export function installCopilotHooks(): void {
  const file = copilotHooksFile();
  const existing = readHooksFile(file) ?? {};
  const hooks: Record<string, CopilotHookCommand[]> = { ...existing.hooks };
  for (const event of COPILOT_HOOK_EVENTS) {
    const others = (Array.isArray(hooks[event]) ? hooks[event] : []).filter((e) => !isOurs(e));
    hooks[event] = [
      ...others,
      { type: 'command', command: commandFor(event), timeoutSec: COPILOT_HOOK_TIMEOUT_SEC },
    ];
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({ ...existing, version: 1, hooks }, null, 2) + '\n');
}

export function uninstallCopilotHooks(): void {
  const file = copilotHooksFile();
  const existing = readHooksFile(file);
  if (!existing) return;
  const hooks: Record<string, CopilotHookCommand[]> = {};
  for (const [event, entries] of Object.entries(existing.hooks ?? {})) {
    const kept = Array.isArray(entries) ? entries.filter((e) => !isOurs(e)) : entries;
    if (!Array.isArray(kept) || kept.length > 0) hooks[event] = kept as CopilotHookCommand[];
  }
  if (Object.keys(hooks).length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.writeFileSync(file, JSON.stringify({ ...existing, hooks }, null, 2) + '\n');
}

export function areCopilotHooksInstalled(): boolean {
  try {
    const hooks = readHooksFile(copilotHooksFile())?.hooks ?? {};
    return COPILOT_HOOK_EVENTS.every((event) => (hooks[event] ?? []).some(isOurs));
  } catch {
    return false;
  }
}
