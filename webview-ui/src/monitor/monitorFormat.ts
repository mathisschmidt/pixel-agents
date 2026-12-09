/**
 * The monitor's numbers as text (pure). Each is a number word the pixel font draws
 * ("45%", "3h", "1.2") followed by its unit as a separate word ("GB", "k"), so PixelText
 * draws the number and leaves the unit in the UI font.
 */

import type { MonitorAgent, TokenTotals } from '../../../core/src/messages.js';

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** Bytes: "512 MB", "1.5 GB". */
export function formatBytes(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${trim(value)} ${UNITS[unit]}`;
}

/** Tokens: "950", "12.3 k", "4.56 M", "1.2 B". */
export function formatTokens(count: number): string {
  if (count < 1000) return String(Math.round(Math.max(0, count)));
  if (count < 1e6) return `${trim(count / 1e3)} k`;
  if (count < 1e9) return `${trim(count / 1e6)} M`;
  return `${trim(count / 1e9)} B`;
}

/** A share (0..1, or more): "45%". */
export function formatShare(share: number): string {
  return `${Math.round(Math.max(0, share) * 100)}%`;
}

/** How long something has run: "<1m", "45m", "3h 12m", "2d 4h". */
export function formatUptime(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** Three significant digits at most, no trailing zeros: 1.50 → "1.5", 123.4 → "123". */
function trim(value: number): string {
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return String(Number(value.toFixed(digits)));
}

export function totalTokens(t: TokenTotals): number {
  return t.input + t.output + t.cacheRead + t.cacheCreation;
}

export function addTokenTotals(a: TokenTotals, b: TokenTotals): TokenTotals {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheCreation: a.cacheCreation + b.cacheCreation,
  };
}

export const NO_TOKENS: TokenTotals = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };

export type AgentSort = 'tokens' | 'memory' | 'cpu';

/** The agents, the biggest user of `by` first (ties: live before asleep, then by id). */
export function sortAgents(agents: readonly MonitorAgent[], by: AgentSort): MonitorAgent[] {
  const value = (a: MonitorAgent): number =>
    by === 'tokens'
      ? totalTokens(a.tokens)
      : by === 'memory'
        ? (a.memoryBytes ?? -1)
        : (a.cpuPercent ?? -1);
  return [...agents].sort(
    (a, b) => value(b) - value(a) || Number(b.live) - Number(a.live) || a.id - b.id,
  );
}
