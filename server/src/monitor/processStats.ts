/**
 * CPU and memory of the agents' processes, for the monitor. One `ps` listing per sample
 * (macOS and Linux; Windows has no `ps`, and the monitor then shows no process numbers):
 * an agent's numbers are its whole process tree's (the CLI and whatever it runs), and its
 * CPU is the CPU time its tree used since the previous sample over the time in between.
 */

import { execFile } from 'child_process';

import { PROCESS_LIST_TIMEOUT_MS } from '../constants.js';

export interface ProcessRow {
  pid: number;
  ppid: number;
  memoryBytes: number;
  cpuSeconds: number;
}

/** `ps` cumulative CPU time: `[[dd-]hh:]mm:ss[.cc]` (Linux `01:02:03`, macOS `1:02.03`). */
export function parseCpuTime(text: string): number {
  const [days, clock] = text.includes('-') ? text.split('-', 2) : ['0', text];
  const parts = clock.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  return Number(days) * 86_400 + seconds;
}

/** One `ps -A -o pid=,ppid=,rss=,time=` listing, by pid. */
export function parseProcessList(output: string): Map<number, ProcessRow> {
  const rows = new Map<number, ProcessRow>();
  for (const line of output.split('\n')) {
    const [pid, ppid, rssKb, time] = line.trim().split(/\s+/);
    const row = {
      pid: Number(pid),
      ppid: Number(ppid),
      memoryBytes: Number(rssKb) * 1024,
      cpuSeconds: parseCpuTime(time ?? ''),
    };
    if (Number.isInteger(row.pid) && Number.isInteger(row.ppid) && row.pid > 0) {
      rows.set(row.pid, row);
    }
  }
  return rows;
}

/** Every process on the machine, or null where they can't be listed. */
export function listProcesses(): Promise<Map<number, ProcessRow> | null> {
  if (process.platform === 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      'ps',
      ['-A', '-o', 'pid=,ppid=,rss=,time='],
      { timeout: PROCESS_LIST_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout) => resolve(err ? null : parseProcessList(stdout)),
    );
  });
}

/** A process and all its descendants: their memory and CPU time added up. */
export function treeTotals(
  rootPid: number,
  rows: Map<number, ProcessRow>,
): { memoryBytes: number; cpuSeconds: number } | null {
  if (!rows.has(rootPid)) return null;
  const children = new Map<number, number[]>();
  for (const row of rows.values()) {
    children.set(row.ppid, [...(children.get(row.ppid) ?? []), row.pid]);
  }
  let memoryBytes = 0;
  let cpuSeconds = 0;
  const queue = [rootPid];
  const seen = new Set<number>();
  while (queue.length > 0) {
    const pid = queue.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const row = rows.get(pid);
    if (!row) continue;
    memoryBytes += row.memoryBytes;
    cpuSeconds += row.cpuSeconds;
    queue.push(...(children.get(pid) ?? []));
  }
  return { memoryBytes, cpuSeconds };
}

/** Samples process trees over time, so CPU is a rate (100 = one core busy). */
export class ProcessSampler {
  private previous = new Map<number, { cpuSeconds: number; at: number }>();

  async sample(
    roots: Map<number, number>,
    now = Date.now(),
  ): Promise<{
    available: boolean;
    byKey: Map<number, { cpuPercent?: number; memoryBytes: number }>;
  }> {
    const byKey = new Map<number, { cpuPercent?: number; memoryBytes: number }>();
    const rows = await listProcesses();
    if (!rows) return { available: false, byKey };
    const next = new Map<number, { cpuSeconds: number; at: number }>();
    for (const [key, pid] of roots) {
      const totals = treeTotals(pid, rows);
      if (!totals) continue;
      const before = this.previous.get(key);
      const elapsed = before ? (now - before.at) / 1000 : 0;
      const cpuPercent =
        before && elapsed > 0
          ? Math.max(0, ((totals.cpuSeconds - before.cpuSeconds) / elapsed) * 100)
          : undefined;
      byKey.set(key, { cpuPercent, memoryBytes: totals.memoryBytes });
      next.set(key, { cpuSeconds: totals.cpuSeconds, at: now });
    }
    this.previous = next;
    return { available: true, byKey };
  }
}
