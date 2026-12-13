import { useSyncExternalStore } from 'react';

/** The password as this page knows it (standalone). */
export interface PasswordState {
  /** What the server wants from this browser before it shows anything. */
  locked: 'login' | 'setup' | null;
  /** Sent by a standalone server; null (VS Code) hides the setting. */
  status: { error?: string } | null;
}

let state: PasswordState = { locked: null, status: null };
const listeners = new Set<() => void>();

function update(patch: Partial<PasswordState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export const setLocked = (locked: 'login' | 'setup'): void => update({ locked });

export const setPasswordStatus = (status: NonNullable<PasswordState['status']>): void =>
  update({ status });

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const usePassword = (): PasswordState => useSyncExternalStore(subscribe, () => state);
