/**
 * Tokens per session, read from the transcripts (the source of truth: what the CLI recorded
 * for every reply), for the monitor. Each transcript is read once, then only what was
 * appended since (by byte offset); the running totals live in
 * ~/.pixel-agents/token-usage.json, so a restart never re-reads a whole history.
 *
 * A reply split over several records (one per content block) shares one message id and
 * repeats its usage: only its last record counts.
 */

import * as fs from 'fs';

import { isRecord } from '../../../core/src/isRecord.js';
import type { TokenTotals } from '../../../core/src/messages.js';
import { TOKEN_READ_CHUNK, TOKEN_USAGE_FILE_NAME } from '../constants.js';
import { dataPath } from '../dataDir.js';
import { writeJsonAtomic } from '../jsonFileWatcher.js';

/** What is known of one transcript. */
interface TranscriptTokens {
  size: number;
  mtimeMs: number;
  /** Bytes read so far (always a line boundary). */
  offset: number;
  totals: TokenTotals;
  /** Totals per local day (YYYY-MM-DD). */
  byDay: Record<string, TokenTotals>;
  /** The last reply counted, which a following record of the same reply replaces. */
  last?: { id: string | null; day: string; usage: TokenTotals };
}

export const NO_TOKENS: TokenTotals = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };

export function addTokens(a: TokenTotals, b: TokenTotals, sign = 1): TokenTotals {
  return {
    input: a.input + sign * b.input,
    output: a.output + sign * b.output,
    cacheRead: a.cacheRead + sign * b.cacheRead,
    cacheCreation: a.cacheCreation + sign * b.cacheCreation,
  };
}

/** The local day of a record's timestamp (today when it has none). */
export function dayOf(timestamp: unknown, now = new Date()): string {
  const date = typeof timestamp === 'string' ? new Date(timestamp) : now;
  const d = Number.isNaN(date.getTime()) ? now : date;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/** A transcript line's reply: its message id, day and usage; null for anything else. */
export function replyUsage(
  line: string,
  translate?: (record: unknown) => unknown,
): { id: string | null; day: string; usage: TokenTotals } | null {
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return null;
  }
  if (translate) record = translate(record);
  if (!isRecord(record) || record.type !== 'assistant' || !isRecord(record.message)) return null;
  const usage = record.message.usage;
  if (!isRecord(usage)) return null;
  const totals = {
    input: count(usage.input_tokens),
    output: count(usage.output_tokens),
    cacheRead: count(usage.cache_read_input_tokens),
    cacheCreation: count(usage.cache_creation_input_tokens),
  };
  if (!totals.input && !totals.output && !totals.cacheRead && !totals.cacheCreation) return null;
  // Without a message id nothing ties two records to one reply: each counts.
  const id = typeof record.message.id === 'string' ? record.message.id : null;
  return { id, day: dayOf(record.timestamp), usage: totals };
}

/** Count the complete lines of `text` into `entry`. */
export function countLines(
  entry: TranscriptTokens,
  text: string,
  translate?: (record: unknown) => unknown,
): void {
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const reply = replyUsage(line, translate);
    if (!reply) continue;
    if (reply.id !== null && entry.last?.id === reply.id) {
      // The same reply again (its next content block): it replaces what was counted.
      entry.totals = addTokens(entry.totals, entry.last.usage, -1);
      const lastDay = entry.byDay[entry.last.day] ?? NO_TOKENS;
      entry.byDay[entry.last.day] = addTokens(lastDay, entry.last.usage, -1);
    }
    entry.totals = addTokens(entry.totals, reply.usage);
    entry.byDay[reply.day] = addTokens(entry.byDay[reply.day] ?? NO_TOKENS, reply.usage);
    entry.last = reply;
  }
}

let cache: Map<string, TranscriptTokens> | null = null;
let cacheHome = '';
let dirty = false;

const cacheFile = () => dataPath(TOKEN_USAGE_FILE_NAME);

function loadCache(): Map<string, TranscriptTokens> {
  if (cache && cacheHome === cacheFile()) return cache;
  cacheHome = cacheFile();
  cache = new Map();
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(cacheFile(), 'utf-8'));
    if (isRecord(raw)) {
      for (const [file, entry] of Object.entries(raw)) {
        if (isRecord(entry) && typeof entry.offset === 'number' && isRecord(entry.totals)) {
          cache.set(file, entry as unknown as TranscriptTokens);
        }
      }
    }
  } catch {
    // None yet (or unreadable): every transcript is read from its start.
  }
  return cache;
}

/** Bytes the monitor may read per snapshot: a long history is counted over several
 *  snapshots rather than freezing the server once. */
export interface ReadBudget {
  bytes: number;
}

/** One transcript's tokens, reading only what was appended since the last time (within
 *  `budget`, which it spends; the rest is read next time). */
export function transcriptTokens(
  file: string,
  budget: ReadBudget = { bytes: Infinity },
  translate?: (record: unknown) => unknown,
): TranscriptTokens | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const entries = loadCache();
  let entry = entries.get(file);
  if (entry && entry.size === stat.size && entry.mtimeMs === stat.mtimeMs) return entry;
  if (!entry || stat.size < entry.offset) {
    entry = { size: 0, mtimeMs: 0, offset: 0, totals: { ...NO_TOKENS }, byDay: {} };
  }
  entries.set(file, entry);
  dirty = true;
  let caughtUp = false;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      while (entry.offset < stat.size && budget.bytes > 0) {
        // At least one whole line, however long; at most what the budget allows beyond it.
        let want = Math.min(stat.size - entry.offset, Math.max(budget.bytes, TOKEN_READ_CHUNK));
        let text = '';
        let end = -1;
        for (;;) {
          const buffer = Buffer.alloc(want);
          const read = fs.readSync(fd, buffer, 0, want, entry.offset);
          text = buffer.toString('utf-8', 0, read);
          end = text.lastIndexOf('\n');
          if (end >= 0 || entry.offset + read >= stat.size) break;
          want *= 2;
        }
        if (end < 0) {
          caughtUp = true; // only a half-written last line left: it waits for the next write
          break;
        }
        const complete = text.slice(0, end + 1);
        const bytes = Buffer.byteLength(complete);
        countLines(entry, complete, translate);
        entry.offset += bytes;
        budget.bytes -= bytes;
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return entry;
  }
  // Up to date only once everything was read; else the next call reads on.
  if (caughtUp || entry.offset >= stat.size) {
    entry.size = stat.size;
    entry.mtimeMs = stat.mtimeMs;
  }
  return entry;
}

/** Write what changed to ~/.pixel-agents/token-usage.json (dropping transcripts that are gone). */
export function saveTokenUsage(): void {
  if (!dirty || !cache) return;
  const kept: Record<string, TranscriptTokens> = {};
  for (const [file, entry] of cache) if (fs.existsSync(file)) kept[file] = entry;
  try {
    writeJsonAtomic(cacheFile(), kept);
    dirty = false;
  } catch (err) {
    console.error('[Pixel Agents] Failed to save token usage:', err);
  }
}
