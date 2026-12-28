/**
 * The roster: every character as its picture and its name, the one being edited
 * highlighted. What a character is (name, roles, Directory, skills) is edited in the
 * Characteristics tab, not here. Desktop: a pane of cards with the actions under them.
 * Phones: a dock pinned to the bottom with small cards, New, Edit/Done and a More sheet.
 */

import { useEffect, useRef, useState } from 'react';

import { directoryOf } from '../../../../core/src/characterDirectories.js';
import type { CharacterProfile } from '../../../../core/src/characterProfiles.js';
import { PixelIcon } from '../../components/ui/PixelIcon.js';
import { castStore } from '../castStore.js';
import { directoryLabel, useOfficeCast } from '../launchCheck.js';
import { ArmedButton } from './ArmedButton.js';
import { type CastActions, useCastActions } from './castActions.js';
import type { SpriteView } from './pixelCanvas.js';
import { SpriteCanvas } from './SpriteCanvas.js';
import { useStudio } from './studio.js';
import { ViewButton } from './ViewButton.js';

const FRONT: SpriteView = { kind: 'frame', facing: 'down', frame: 0 };

/** The roster's actions on the cast, as both rosters list them. */
const ROSTER_ACTIONS: { label: string; title?: string; run: (a: CastActions) => void }[] = [
  { label: 'Duplicate', run: (a) => a.duplicate() },
  {
    label: 'New random',
    title: 'Add a new character with random clothes, hair and colours',
    run: (a) => a.addRandom(),
  },
  {
    label: 'Randomize',
    title: 'Re-roll the character you are editing',
    run: (a) => a.randomizeCurrent(),
  },
  {
    label: 'Save PNG',
    title: 'Save the character you are editing as a single sprite sheet',
    run: (a) => void a.savePng(),
  },
  {
    label: 'Save config',
    title:
      "Save this character's settings (parts, colours, pixel edits) as a .json file you can load back later",
    run: (a) => void a.saveConfig(),
  },
  {
    label: 'Load config',
    title: 'Add characters from saved .json config files',
    run: (a) => a.loadConfigs(),
  },
];

/** Undo and Redo, for the desktop header and the phone's More sheet. */
export function HistoryButtons() {
  const { cast, undo, redo } = useStudio();
  return (
    <>
      <ViewButton title="Undo (⌘Z)" icon="undo" disabled={!cast.canUndo} onClick={undo}>
        Undo
      </ViewButton>
      <ViewButton title="Redo (⇧⌘Z)" icon="redo" disabled={!cast.canRedo} onClick={redo}>
        Redo
      </ViewButton>
    </>
  );
}

/** The cast's indices grouped by Directory: Global first, then each Directory in the order its
 *  characters appear (an unlisted Directory is its path). */
function groupByDirectory(
  profiles: readonly CharacterProfile[],
  directories: readonly { name: string; path: string }[],
): { label: string; indices: number[] }[] {
  const groups = new Map<string, { label: string; indices: number[] }>();
  profiles.forEach((p, i) => {
    const key = directoryOf(p)?.replace(/[\\/]+$/, '') ?? '';
    const group = groups.get(key) ?? { label: directoryLabel(p, directories), indices: [] };
    group.indices.push(i);
    groups.set(key, group);
  });
  return [...groups].sort(([a], [b]) => Number(a !== '') - Number(b !== '')).map(([, g]) => g);
}

export function RosterPane() {
  const { renderer, cast, dpr, setTab } = useStudio();
  const { directories } = useOfficeCast();
  const actions = useCastActions();
  const groups = groupByDirectory(cast.profiles, directories);
  return (
    <section className="chv-box chv-roster" aria-label="Roster">
      <h2>Roster</h2>
      <div className="chv-groups">
        {groups.map((group) => (
          <section key={group.label} className="chv-group" aria-label={group.label}>
            <h3 className="chv-group-head">
              {group.label} <span>{group.indices.length}</span>
            </h3>
            <div className="chv-rail">
              {group.indices.map((i) => {
                const p = cast.profiles[i];
                return (
                  <button
                    key={i}
                    type="button"
                    className="chv-card chv-card-pick"
                    aria-current={i === cast.current}
                    aria-label={`Edit ${p.name || `char_${i}`}`}
                    title={`${p.name || `char_${i}`} · ${directoryLabel(p, directories)}`}
                    onClick={() => castStore.select(i)}
                    onDoubleClick={() => setTab('traits')}
                  >
                    <SpriteCanvas sheet={renderer.sheet(p)} view={FRONT} scale={2} dpr={dpr} />
                    <span className="chv-card-name">{p.name || `char_${i}`}</span>
                    {p.multiSession && <span className="chv-card-dir">multi-session</span>}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
        <button type="button" className="chv-card chv-card-add" onClick={actions.add}>
          + New character
        </button>
      </div>
      <div className="chv-roster-actions">
        {ROSTER_ACTIONS.map((action) => (
          <ViewButton key={action.label} title={action.title} onClick={() => action.run(actions)}>
            {action.label}
          </ViewButton>
        ))}
        <ViewButton
          className="chv-roster-zip"
          title="Save every character's sheet and config in one .zip"
          onClick={() => void actions.saveRoster()}
        >
          Save roster .zip
        </ViewButton>
      </div>
    </section>
  );
}

/** The phone's More sheet: every roster action (what the character is lives in its
 *  Characteristics tab). */
function MoreSheet({ onClose }: { onClose: () => void }) {
  const { cast } = useStudio();
  const actions = useCastActions();
  const run = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <div className="chv-box chv-more" role="dialog" aria-label="Character actions">
      <div className="chv-more-grid">
        <HistoryButtons />
        {ROSTER_ACTIONS.map((action) => (
          <ViewButton key={action.label} onClick={run(() => action.run(actions))}>
            {action.label}
          </ViewButton>
        ))}
        <ArmedButton
          as={ViewButton}
          label="Remove"
          confirmLabel="Tap to confirm"
          disabled={cast.profiles.length < 2}
          onConfirm={run(() => actions.remove(cast.current))}
        />
        <ViewButton primary onClick={run(() => void actions.saveRoster())}>
          Save roster .zip
        </ViewButton>
      </div>
    </div>
  );
}

export function PhoneDock() {
  const { renderer, cast, dpr, phoneMode, setPhoneMode, editor, closeEditor } = useStudio();
  const actions = useCastActions();
  const [moreOpen, setMoreOpen] = useState(false);
  const rail = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLElement>(null);

  // keep the current card in view
  const current = cast.current;
  useEffect(() => {
    const card = rail.current?.children[current] as HTMLElement | undefined;
    if (!card || !rail.current) return;
    const r = card.getBoundingClientRect();
    const m = rail.current.getBoundingClientRect();
    if (r.left < m.left || r.right > m.right) rail.current.scrollLeft += r.left - m.left - 8;
  }, [current]);

  // the page leaves room for the dock (and the More sheet sits above it)
  useEffect(() => {
    const el = dock.current;
    if (!el) return;
    const sync = () =>
      el.closest<HTMLElement>('.chv-root')?.style.setProperty('--dock-h', `${el.offsetHeight}px`);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // a press outside the More sheet closes it
  useEffect(() => {
    if (!moreOpen) return;
    const onPress = (e: PointerEvent) => {
      if (!(e.target as Element).closest('.chv-more, .chv-dock-more')) setMoreOpen(false);
    };
    document.addEventListener('pointerdown', onPress);
    return () => document.removeEventListener('pointerdown', onPress);
  }, [moreOpen]);

  const editing = phoneMode !== 'wardrobe';
  return (
    <>
      <nav ref={dock} className="chv-dock" aria-label="Roster">
        <div className="chv-dock-rail" ref={rail}>
          {cast.profiles.map((p, i) => (
            <button
              key={i}
              type="button"
              className="chv-mcard"
              aria-current={i === cast.current}
              aria-label={`Edit ${p.name || `char_${i}`}`}
              onClick={() => {
                if (i === cast.current) return;
                castStore.select(i);
                if (editor) closeEditor();
              }}
            >
              <SpriteCanvas sheet={renderer.sheet(p)} view={FRONT} scale={1.5} dpr={dpr} />
              <span>{p.name || `char_${i}`}</span>
            </button>
          ))}
        </div>
        <div className="chv-dock-actions">
          <button
            type="button"
            className="chv-dbtn"
            title="Add a new character"
            onClick={() => {
              if (editor) closeEditor();
              setPhoneMode('wardrobe');
              actions.add();
            }}
          >
            <PixelIcon name="plus" />
            <span>New</span>
          </button>
          <button
            type="button"
            className="chv-dbtn chv-dbtn-primary"
            title="Edit this character's sheet frame by frame"
            onClick={() => {
              setMoreOpen(false);
              if (editor) closeEditor();
              setPhoneMode(editing ? 'wardrobe' : 'sheet');
            }}
          >
            <PixelIcon name={editing ? 'check' : 'pencil'} />
            <span>{editing ? 'Done' : 'Edit'}</span>
          </button>
          <button
            type="button"
            className="chv-dbtn chv-dock-more"
            aria-expanded={moreOpen}
            title="More actions"
            onClick={() => setMoreOpen((open) => !open)}
          >
            <PixelIcon name="more" />
            <span>More</span>
          </button>
        </div>
      </nav>
      {moreOpen && <MoreSheet onClose={() => setMoreOpen(false)} />}
    </>
  );
}
