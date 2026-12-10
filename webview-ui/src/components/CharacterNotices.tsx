import { useEffect, useState } from 'react';

import { useCast } from '../characters/castStore.js';
import { dismissMadeGlobal, useCharactersMadeGlobal } from '../characters/characterNotices.js';
import { characterLabel } from '../characters/profiles.js';
import { CHARACTERS_STATUS_MS } from '../constants.js';
import { transport } from '../transport/index.js';
import { CharacterMugShot } from './CharacterMugShot.js';
import { Button } from './ui/Button.js';
import { Modal } from './ui/Modal.js';

interface CharactersMadeGlobalProps {
  /** Open the Characters view on this character (its Characteristics tab). */
  onCheck: (characterId: string) => void;
}

/**
 * The warning the move to one Directory per character leaves (`charactersMadeGlobal`): these
 * characters were default characters of several Directories, so they are global now, to be
 * attached to their Directory again. Seen (OK, or Check), it is dismissed for every office.
 */
export function CharactersMadeGlobalNotice({ onCheck }: CharactersMadeGlobalProps) {
  const ids = useCharactersMadeGlobal();
  const cast = useCast();
  const shown = ids
    .map((id) => cast.profiles.findIndex((p) => p.id === id))
    .filter((palette) => palette >= 0);
  const dismiss = () => {
    dismissMadeGlobal();
    transport.send({ type: 'dismissCharactersMadeGlobal' });
  };
  return (
    <Modal isOpen={shown.length > 0} onClose={dismiss} title="Characters made global">
      <div className="flex flex-col gap-8 px-10 py-4 max-w-md" data-testid="characters-made-global">
        <p className="text-base m-0">
          {shown.length === 1 ? 'This character was' : 'These characters were'} a default of several
          Directories. A character now belongs to one Directory, or to all:{' '}
          {shown.length === 1 ? 'it is' : 'they are'} global for now. Attach each to its Directory
          again in its Characteristics tab.
        </p>
        <ul className="list-none m-0 p-0 flex flex-wrap gap-8">
          {shown.map((palette) => (
            <li key={palette} className="flex flex-col items-center gap-2">
              <span className="flex border-2 border-border bg-bg-thumb">
                <CharacterMugShot palette={palette} repeat={0} />
              </span>
              <span className="text-sm text-text-muted">
                {characterLabel(cast.profiles[palette], palette)}
              </span>
            </li>
          ))}
        </ul>
        <div className="flex gap-4 justify-end">
          <Button variant="default" onClick={dismiss}>
            OK
          </Button>
          <Button
            variant="accent"
            onClick={() => {
              const first = cast.profiles[shown[0]]?.id;
              dismiss();
              if (first) onCheck(first);
            }}
          >
            Check
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** A launch the server refused (`launchRefused`), said for a moment at the top. */
export function LaunchRefusedToast() {
  const [reason, setReason] = useState<string | null>(null);
  useEffect(
    () =>
      transport.onMessage((msg) => {
        if (msg.type === 'launchRefused') setReason(msg.reason);
      }),
    [],
  );
  useEffect(() => {
    if (!reason) return;
    const timer = setTimeout(() => setReason(null), CHARACTERS_STATUS_MS.err);
    return () => clearTimeout(timer);
  }, [reason]);
  if (!reason) return null;
  return (
    <div
      role="status"
      data-testid="launch-refused"
      className="absolute mobile-safe-top left-1/2 -translate-x-1/2 z-60 mt-8 pixel-panel px-12 py-6 text-sm max-w-md"
      onClick={() => setReason(null)}
    >
      {reason}
    </div>
  );
}
