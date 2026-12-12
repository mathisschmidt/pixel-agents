import { useSyncExternalStore } from 'react';

/** Password protection as this page knows it (standalone). */
export interface PasswordState {
  /** The server wants a password from this browser. */
  locked: boolean;
  /** Told to token holders only; null hides the setting. */
  status: { enabled: boolean; error?: string } | null;
}

let state: PasswordState = { locked: false, status: null };
const listeners = new Set<() => void>();

function update(patch: Partial<PasswordState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export const setLocked = (): void => update({ locked: true });

export const setPasswordStatus = (status: NonNullable<PasswordState['status']>): void =>
  update({ status });

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const usePassword = (): PasswordState => useSyncExternalStore(subscribe, () => state);
