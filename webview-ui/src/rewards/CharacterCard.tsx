import { useEffect, useRef, useState } from 'react';

import { MAX_REWARD_REASON_LENGTH, MAX_STARS, starsOf } from '../../../core/src/rewards.js';
import { useCast } from '../characters/castStore.js';
import { characterLabel } from '../characters/profiles.js';
import { Button } from '../components/ui/Button.js';
import { PixelText } from '../components/ui/PixelText.js';
import {
  CHARACTER_CARD_GAUGE_HEIGHT_PX,
  CHARACTER_CARD_WIDTH_PX,
  OFFICE_CANVAS_TEST_ID,
} from '../constants.js';
import { timeAgo } from '../conversations/timeAgo.js';
import { ContextBar } from '../office/ContextBar.js';
import { contextLeft } from '../office/contextGauge.js';
import type { Character } from '../office/types.js';
import { useTasks } from '../taskBoard/taskStore.js';
import {
  CARD_STATUS_TEXT,
  cardStatus,
  currentTask,
  lastRewardSummary,
  tasksDone,
} from './cardInfo.js';
import { sendReward } from './rewardActions.js';
import { nowMs, useRewards } from './rewardStore.js';
import { StarCount } from './StarCount.js';

const STATUS_COLOR: Record<ReturnType<typeof cardStatus>, string> = {
  active: 'var(--color-status-active)',
  done: 'var(--color-status-success)',
  waiting: 'var(--color-status-permission)',
  asleep: 'var(--color-text-muted)',
  idle: 'var(--color-text-muted)',
};

/**
 * The card a press on a character opens: who it is, how it is doing, its stars and the
 * buttons to reward (+1) or scold (-1) it with an optional short reason. It hangs above the
 * character's label, so it follows the character; a press outside it (other than on the
 * office, which decides for itself) or Escape closes it. The agent's own action (open its
 * terminal, or wake it when asleep) is the button at its foot: a press on the character no
 * longer wakes an agent, since rewarding it should not cost a session.
 *
 * Nothing here edits the stars: it asks the server (rewardCharacter) and shows its answer.
 */
export function CharacterCard({
  agentId,
  character,
  onOpenAgent,
  onClose,
}: {
  agentId: number;
  character: Character;
  onOpenAgent: (agentId: number) => void;
  onClose: () => void;
}) {
  const cast = useCast();
  const rewards = useRewards();
  const tasks = useTasks();
  const [reason, setReason] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  // Escape, or a press outside the card and the office (the office closes or moves it itself)
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (ref.current?.contains(target)) return;
      if (target?.closest?.(`[data-testid="${OFFICE_CANVAS_TEST_ID}"]`)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const profile = cast.profiles[character.palette];
  const characterId = profile?.id;
  const name = characterLabel(profile, character.palette);
  const roles = profile?.roles?.length ? profile.roles : profile?.role ? [profile.role] : [];
  const status = cardStatus(character);
  const stars = starsOf(rewards, characterId);
  const reward = characterId ? rewards[characterId] : undefined;
  const last = lastRewardSummary(reward, (at) => timeAgo(at, nowMs()));
  const task = currentTask(tasks, agentId);
  const done = tasksDone(tasks, agentId);
  const contextUsed =
    character.contextReported && character.maxContextTokens > 0
      ? character.contextTokens / character.maxContextTokens
      : null;

  const give = (delta: 1 | -1) => {
    if (!characterId) return;
    sendReward(characterId, delta, reason);
    setReason('');
  };

  return (
    <div
      ref={ref}
      className="pixel-panel flex flex-col gap-4 px-8 py-6 text-text"
      style={{ width: CHARACTER_CARD_WIDTH_PX, maxWidth: '90vw', pointerEvents: 'auto' }}
      data-testid="character-card"
      data-agent-id={agentId}
      data-character-id={characterId}
      role="dialog"
      aria-label={`${name}'s card`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex flex-col gap-0">
        <span className="text-base leading-none overflow-hidden text-ellipsis whitespace-nowrap">
          {name}
        </span>
        {roles.length > 0 && (
          <span
            className="text-2xs leading-none text-text-muted overflow-hidden text-ellipsis whitespace-nowrap"
            data-testid="character-card-roles"
          >
            {roles.join(' · ')}
          </span>
        )}
      </div>

      <div className="flex items-center gap-5">
        <span
          className="w-6 h-6 shrink-0"
          style={{ background: STATUS_COLOR[status] }}
          aria-hidden="true"
        />
        <span className="text-sm leading-none" data-testid="character-card-status">
          {CARD_STATUS_TEXT[status]}
        </span>
      </div>

      {contextUsed !== null && (
        <ContextBar
          used={contextUsed}
          height={CHARACTER_CARD_GAUGE_HEIGHT_PX}
          style={{ width: '100%' }}
          title={`${Math.round(contextLeft(contextUsed) * 100)}% context left`}
        />
      )}

      <div className="flex items-center justify-between gap-5">
        <StarCount characterId={characterId} stars={stars} scale={2} />
        <div className="flex gap-4">
          <Button
            size="icon_lg"
            variant="default"
            icon="minus"
            disabled={!characterId || stars <= 0}
            onClick={() => give(-1)}
            title="Disappointed: take a star"
            aria-label="Take a star"
            data-testid="star-minus"
          />
          <Button
            size="icon_lg"
            variant="accent"
            icon="plus"
            disabled={!characterId || stars >= MAX_STARS}
            onClick={() => give(1)}
            title="Reward: give a star"
            aria-label="Give a star"
            data-testid="star-plus"
          />
        </div>
      </div>

      <input
        type="text"
        value={reason}
        maxLength={MAX_REWARD_REASON_LENGTH}
        placeholder="Reason (optional)"
        onChange={(e) => setReason(e.target.value)}
        // typing must not trigger the office's shortcuts
        onKeyDown={(e) => {
          if (e.key !== 'Escape') e.stopPropagation();
        }}
        className="bg-bg-dark border-2 border-border rounded-none px-4 py-2 text-xs text-text w-full"
        data-testid="star-reason"
      />

      <div className="flex flex-col gap-2 text-2xs leading-none text-text-muted">
        {task && (
          <span className="overflow-hidden text-ellipsis whitespace-nowrap" title={task.title}>
            On: {task.title}
          </span>
        )}
        <span className="inline-flex items-center gap-4">
          Tasks done <PixelText text={String(done)} scale={1} />
        </span>
        {last && (
          <span
            className="overflow-hidden text-ellipsis whitespace-nowrap"
            title={last.reason}
            data-testid="character-card-last"
          >
            Last {last.delta > 0 ? '+1' : '-1'} {last.when}
            {last.reason ? ` · ${last.reason}` : ''}
          </span>
        )}
      </div>

      <Button
        size="sm"
        variant="default"
        onClick={() => onOpenAgent(agentId)}
        data-testid="character-card-open"
      >
        {character.asleep ? 'Wake' : 'Open terminal'}
      </Button>
    </div>
  );
}
