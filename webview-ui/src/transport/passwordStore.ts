import { useSyncExternalStore } from 'react';

import type { LoginRecord, PasskeyInfo, SessionInfo } from '../../../core/src/messages.js';

/** The password as this page knows it (standalone). */
export interface PasswordState {
  /** What the server wants from this browser before it shows anything. */
  locked: 'login' | 'setup' | null;
  /** Sent by a standalone server; null (VS Code) hides the Security dialog. */
  status: { error?: string } | null;
  sessions: SessionInfo[];
  logins: LoginRecord[];
  passkeys: PasskeyInfo[];
  /** Undefined = TOTP is off. */
  recoveryCodesLeft?: number;
  /** An enrolment under way, and the recovery codes it ended with. */
  totpSetup?: { secret: string; uri: string };
  recoveryCodes?: string[];
}

let state: PasswordState = { locked: null, status: null, sessions: [], passkeys: [], logins: [] };
const listeners = new Set<() => void>();

function update(patch: Partial<PasswordState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export const setLocked = (locked: 'login' | 'setup'): void => update({ locked });

export const setPasswordStatus = (status: NonNullable<PasswordState['status']>): void =>
  update({ status });

/** A state also means the last action went through: its error is over. */
export const setSecurityState = (
  sessions: SessionInfo[],
  passkeys: PasskeyInfo[],
  logins: LoginRecord[],
  recoveryCodesLeft?: number,
): void => update({ sessions, passkeys, logins, recoveryCodesLeft, status: {} });

export const setTotpSetup = (totpSetup: NonNullable<PasswordState['totpSetup']>): void =>
  update({ totpSetup, status: {} });

export const setRecoveryCodes = (recoveryCodes: string[]): void =>
  update({ totpSetup: undefined, recoveryCodes });

/** The secrets leave the page with the dialog. */
export const forgetTotpSecrets = (): void =>
  update({ totpSetup: undefined, recoveryCodes: undefined });

/** The name typed for the passkey being added. */
export let passkeyName = '';
export const setPasskeyName = (name: string): void => {
  passkeyName = name;
};

/** False where a browser allows no passkey: plain HTTP off localhost, or an IP address. */
export const passkeysWork = (): boolean =>
  window.isSecureContext &&
  'PublicKeyCredential' in window &&
  !/^[\d.]+$|^\[/.test(window.location.hostname);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const usePassword = (): PasswordState => useSyncExternalStore(subscribe, () => state);
