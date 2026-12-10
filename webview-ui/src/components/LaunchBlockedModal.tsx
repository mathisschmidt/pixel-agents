import type { LaunchCharacter } from '../../../core/src/characterDirectories.js';
import { useCast } from '../characters/castStore.js';
import type { LaunchTarget } from '../characters/launchCheck.js';
import { characterLabel } from '../characters/profiles.js';
import { CharacterMugShot } from './CharacterMugShot.js';
import { Button } from './ui/Button.js';
import { Modal } from './ui/Modal.js';

/** A launch the office could not make, and where it was for. */
export interface LaunchBlocked {
  directory: LaunchTarget;
  refusal: Extract<LaunchCharacter, { ok: false }>;
}

interface LaunchBlockedModalProps {
  blocked: LaunchBlocked | null;
  onClose: () => void;
  /** The agent wearing `palette`, if one does (to go to it). */
  agentWearing: (palette: number) => number | undefined;
  onOpenAgent: (agentId: number) => void;
  /** Make a copy of `palette` for the Directory (null: a new character) and open
   *  it in the Characters view, to name and save. */
  onDuplicate: (palette: number | null) => void;
}

/**
 * One character runs one session at a time: a launch with nobody free to wear lands here
 * instead. It shows who is at work in that Directory (its own characters, then the global
 * ones), each to go to or to duplicate for the Directory. More hands are the user's call.
 */
export function LaunchBlockedModal({
  blocked,
  onClose,
  agentWearing,
  onOpenAgent,
  onDuplicate,
}: LaunchBlockedModalProps) {
  const cast = useCast();
  const refusal = blocked?.refusal;
  const name = blocked?.directory.name ?? '';
  const atWork = refusal?.atWork ?? (refusal?.palette !== undefined ? [refusal.palette] : []);
  const title =
    refusal?.reason === 'noCharacters'
      ? `No character for ${name}`
      : refusal?.reason === 'elsewhere'
        ? 'Another Directory’s character'
        : `Everyone in ${name} is at work`;
  const text =
    refusal?.reason === 'noCharacters'
      ? `Every character belongs to another Directory. Make one for ${name}, or make one global in the Characters view.`
      : refusal?.reason === 'elsewhere'
        ? 'This character works only in its own Directory. Duplicate it for this one, or launch it there.'
        : 'One character runs one session at a time. Duplicate one for another hand, or go to one of them.';

  return (
    <Modal isOpen={blocked !== null} onClose={onClose} title={title}>
      <div className="flex flex-col gap-8 px-10 py-4 max-w-md" data-testid="launch-blocked">
        <p className="text-base m-0">{text}</p>
        {atWork.length > 0 && (
          <ul className="list-none m-0 p-0 flex flex-col gap-4 max-h-[50vh] overflow-y-auto pixel-scrollbar">
            {atWork.map((palette) => {
              const label = characterLabel(cast.profiles[palette], palette);
              const agentId = agentWearing(palette);
              return (
                <li key={palette} className="flex items-center gap-8">
                  <span className="flex border-2 border-border bg-bg-thumb">
                    <CharacterMugShot palette={palette} repeat={0} />
                  </span>
                  <span className="flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
                    {label}
                  </span>
                  {agentId !== undefined && (
                    <Button
                      variant="default"
                      onClick={() => {
                        onClose();
                        onOpenAgent(agentId);
                      }}
                    >
                      Go to
                    </Button>
                  )}
                  <Button
                    variant="default"
                    onClick={() => {
                      onClose();
                      onDuplicate(palette);
                    }}
                  >
                    Duplicate
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex gap-4 justify-end flex-wrap">
          <Button variant="default" onClick={onClose}>
            Close
          </Button>
          {refusal?.reason === 'noCharacters' && (
            <Button
              variant="accent"
              onClick={() => {
                onClose();
                onDuplicate(null);
              }}
            >
              New character for {name}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
