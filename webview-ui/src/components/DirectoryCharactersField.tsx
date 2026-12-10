import { useState } from 'react';

import { directoryOf } from '../../../core/src/characterDirectories.js';
import type { DirectoryCharacterOrder } from '../../../core/src/messages.js';
import { useCast } from '../characters/castStore.js';
import { characterLabel } from '../characters/profiles.js';
import { getLoadedCharacterCount } from '../office/sprites/spriteData.js';
import { CharacterMugShot } from './CharacterMugShot.js';
import { PixelIcon } from './ui/PixelIcon.js';

interface DirectoryCharactersFieldProps {
  /** The Directory's own characters (palette indices): those attached to it. */
  characters: number[];
  order: DirectoryCharacterOrder;
  onChange: (characters: number[], order: DirectoryCharacterOrder) => void;
}

const ORDER_HINT: Record<DirectoryCharacterOrder, string> = {
  priority:
    'They work only here. A launch here wears the first one not at work, then a free global character.',
  random:
    'They work only here. A launch here wears a random one not at work, then a free global character.',
};

/**
 * The Directory modal's characters: the ones attached to this Directory, in the cast's order
 * (× makes one global again), a `+` that opens the global characters to attach one, and
 * whether launches take them in order or at random. Attaching happens when the Directory is
 * saved (useDirectoryEditor); a character of another Directory moves from the Characters
 * view's Characteristics tab.
 */
export function DirectoryCharactersField({
  characters,
  order,
  onChange,
}: DirectoryCharactersFieldProps) {
  const cast = useCast();
  const [isPicking, setIsPicking] = useState(false);
  const count = getLoadedCharacterCount();
  const chosen = characters.filter((c) => c < count).sort((a, b) => a - b);
  // Global characters only: an attached one belongs to its own Directory.
  const available = Array.from({ length: count }, (_, i) => i).filter(
    (i) => !chosen.includes(i) && directoryOf(cast.profiles[i]) === undefined,
  );
  const label = (i: number) => characterLabel(cast.profiles[i], i);

  return (
    <div data-testid="directory-characters-field" className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-8">
        <span className="text-xs text-text-muted">Its characters</span>
        {chosen.length > 0 && (
          <span className="flex gap-4">
            {(['priority', 'random'] as const).map((o) => (
              <button
                key={o}
                type="button"
                onClick={() => onChange(chosen, o)}
                aria-pressed={order === o}
                className={`text-xs py-1 px-4 border-2 rounded-none cursor-pointer ${
                  order === o
                    ? 'bg-accent border-accent text-text'
                    : 'bg-transparent border-border text-text-muted hover:text-text'
                }`}
              >
                {o === 'priority' ? 'In order' : 'Random'}
              </button>
            ))}
          </span>
        )}
      </div>
      <div className="flex items-stretch gap-4 overflow-x-auto overscroll-contain pixel-scrollbar pb-2">
        {chosen.map((palette) => (
          <div
            key={palette}
            title={label(palette)}
            className="relative shrink-0 flex border-2 border-border bg-bg-thumb"
          >
            <CharacterMugShot palette={palette} repeat={0} />
            <button
              type="button"
              onClick={() =>
                onChange(
                  chosen.filter((c) => c !== palette),
                  order,
                )
              }
              aria-label={`Make ${label(palette)} global`}
              title="Make global (usable in every Directory)"
              className="absolute top-0 right-0 flex p-2 bg-bg border-none rounded-none cursor-pointer leading-none text-text-muted hover:text-text"
            >
              <PixelIcon name="close" scale={1} />
            </button>
          </div>
        ))}
        {available.length > 0 && (
          <button
            type="button"
            onClick={() => setIsPicking((open) => !open)}
            aria-expanded={isPicking}
            aria-label="Attach a character"
            title="Attach a global character to this Directory"
            className={`shrink-0 w-44 flex items-center justify-center border-2 border-dashed rounded-none cursor-pointer bg-transparent ${
              isPicking
                ? 'border-accent-bright text-text'
                : 'border-border text-text-muted hover:text-text'
            }`}
          >
            <PixelIcon name="plus" />
          </button>
        )}
      </div>
      {isPicking && available.length > 0 && (
        <div
          data-testid="directory-character-options"
          className="flex flex-wrap gap-4 max-h-120 overflow-y-auto pixel-scrollbar"
        >
          {available.map((palette) => (
            <button
              key={palette}
              type="button"
              onClick={() => {
                onChange([...chosen, palette], order);
                if (available.length === 1) setIsPicking(false);
              }}
              aria-label={`Attach ${label(palette)}`}
              title={label(palette)}
              className="shrink-0 flex p-0 bg-bg-thumb border-2 border-transparent rounded-none cursor-pointer hover:border-border"
            >
              <CharacterMugShot palette={palette} repeat={0} />
            </button>
          ))}
        </div>
      )}
      <span className="text-2xs text-text-muted">
        {chosen.length === 0
          ? 'None of its own: agents launched here wear a free global character.'
          : ORDER_HINT[order]}
      </span>
    </div>
  );
}
