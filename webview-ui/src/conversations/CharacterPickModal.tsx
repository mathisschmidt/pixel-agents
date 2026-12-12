import { createPortal } from 'react-dom';

import { freeCharactersFor } from '../../../core/src/characterDirectories.js';
import { useCast } from '../characters/castStore.js';
import { useOfficeCast } from '../characters/launchCheck.js';
import { characterLabel } from '../characters/profiles.js';
import { CharacterMugShot } from '../components/CharacterMugShot.js';
import { Modal } from '../components/ui/Modal.js';
import { CHARACTER_PICK_MUGSHOT_ZOOM, CHARACTER_PICK_Z_INDEX } from '../constants.js';
import { getLoadedCharacterCount } from '../office/sprites/spriteData.js';

/** What the picker is for: a new session in a Directory, or one of its past conversations resumed. */
export interface CharacterPickTarget {
  directory: { name: string; path: string };
  /** Set: resume this conversation. Absent: start a new session. */
  sessionId?: string;
}

interface CharacterPickModalProps {
  target: CharacterPickTarget | null;
  onPick: (target: CharacterPickTarget, palette: number) => void;
  onClose: () => void;
}

/**
 * Who works on it: the characters free to take a session in a Directory (global, or attached to
 * it, and with no agent at work: one character, one session). A conversation belongs to no
 * character, so a resume asks the same. With nobody free nothing can be launched, and it says so.
 * Portalled to the body, like DeleteConversationModal (the sidebar is transformed).
 */
export function CharacterPickModal({ target, onPick, onClose }: CharacterPickModalProps) {
  const cast = useCast();
  const { worn } = useOfficeCast();
  const free = target
    ? freeCharactersFor(
        cast.profiles,
        getLoadedCharacterCount(),
        new Set(worn.keys()),
        target.directory.path,
      )
    : [];
  return createPortal(
    <Modal
      isOpen={target !== null}
      onClose={onClose}
      title={target?.sessionId ? 'Resume with…' : 'New session with…'}
      zIndex={CHARACTER_PICK_Z_INDEX}
    >
      <div className="flex flex-col gap-8 px-10 py-4 max-w-md" data-testid="character-pick">
        {target && <p className="m-0 text-sm text-text-muted">In {target.directory.name}</p>}
        {free.length === 0 ? (
          <p className="m-0 text-sm" data-testid="character-pick-none">
            Every character that can work here is at work.
          </p>
        ) : (
          <div className="flex flex-wrap gap-6">
            {free.map((palette) => (
              <button
                key={palette}
                type="button"
                data-testid="character-pick-option"
                onClick={() => target && onPick(target, palette)}
                className="flex flex-col items-center gap-2 px-6 py-4 bg-bg-thumb border-2 border-transparent rounded-none cursor-pointer text-sm hover:border-border active:border-accent-bright"
              >
                <CharacterMugShot palette={palette} repeat={0} zoom={CHARACTER_PICK_MUGSHOT_ZOOM} />
                <span className="max-w-[9ch] overflow-hidden text-ellipsis whitespace-nowrap">
                  {characterLabel(cast.profiles[palette], palette)}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>,
    document.body,
  );
}
