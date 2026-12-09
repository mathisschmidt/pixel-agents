/**
 * The monitor's last snapshot (monitorSnapshot), outside React like the task board's store.
 * While a monitor is open it asks the server again every MONITOR_POLL_MS (useMonitor): the
 * snapshot is sent to the asker alone, so a closed monitor costs nothing.
 */

import { useEffect, useSyncExternalStore } from 'react';

import { isRecord } from '../../../core/src/isRecord.js';
import type { MonitorSnapshot } from '../../../core/src/messages.js';
import { MONITOR_POLL_MS } from '../constants.js';
import { transport } from '../transport/index.js';

let snapshot: MonitorSnapshot | null = null;
const listeners = new Set<() => void>();

/** Take a monitor message (useExtensionMessages). Returns whether it was one. */
export function handleMonitorMessage(msg: { type?: unknown }): boolean {
  if (msg.type !== 'monitorSnapshot') return false;
  const body: Record<string, unknown> = msg;
  if (Array.isArray(body.agents) && Array.isArray(body.projects) && isRecord(body.host)) {
    snapshot = msg as MonitorSnapshot;
    for (const listener of listeners) listener();
  }
  return true;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const current = (): MonitorSnapshot | null => snapshot;

/** The last snapshot (null before the first), asking for a new one while `open`. */
export function useMonitor(open: boolean): MonitorSnapshot | null {
  useEffect(() => {
    if (!open) return;
    const ask = () => transport.send({ type: 'requestMonitor' });
    ask();
    const timer = setInterval(ask, MONITOR_POLL_MS);
    return () => clearInterval(timer);
  }, [open]);
  return useSyncExternalStore(subscribe, current);
}
