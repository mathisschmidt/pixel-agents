import { useSyncExternalStore } from 'react';

import type { SessionInfo } from '../../../core/src/messages.js';

/** The password as this page knows it (standalone). */
export interface PasswordState {
  /** What the server wants from this browser before it shows anything. */
  locked: 'login' | 'setup' | null;
  /** Sent by a standalone server; null (VS Code) hides the Security dialog. */
  status: { error?: string } | null;
  sessions: SessionInfo[];
}

let state: PasswordState = { locked: null, status: null, sessions: [] };
const listeners = new Set<() => void>();

function update(patch: Partial<PasswordState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export const setLocked = (locked: 'login' | 'setup'): void => update({ locked });

export const setPasswordStatus = (status: NonNullable<PasswordState['status']>): void =>
  update({ status });

/** A list also means the last action went through: its error is over. */
export const setSessions = (sessions: SessionInfo[]): void => update({ sessions, status: {} });

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const usePassword = (): PasswordState => useSyncExternalStore(subscribe, () => state);
