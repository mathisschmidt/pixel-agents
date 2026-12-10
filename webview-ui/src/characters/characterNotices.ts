/**
 * The characters the move to one Directory per character made global
 * (`charactersMadeGlobal`), kept outside React: the warning arrives during the handshake,
 * while the office still shows its loading screen (CharacterNotices.tsx shows it).
 */

import { useSyncExternalStore } from 'react';

import type { ServerMessage } from '../../../core/src/messages.js';

let madeGlobal: string[] = [];
const listeners = new Set<() => void>();
const setMadeGlobal = (ids: string[]) => {
  madeGlobal = ids;
  for (const listener of listeners) listener();
};

/** useExtensionMessages hands over `charactersMadeGlobal`; true when it was that. */
export function handleCharacterNoticeMessage(msg: ServerMessage): boolean {
  if (msg.type !== 'charactersMadeGlobal') return false;
  setMadeGlobal(msg.characterIds);
  return true;
}

/** The warning seen: forget it here (the server is told by the caller). */
export const dismissMadeGlobal = (): void => setMadeGlobal([]);

/** The characters' permanent ids, kept current for React. */
export function useCharactersMadeGlobal(): string[] {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => madeGlobal,
  );
}
