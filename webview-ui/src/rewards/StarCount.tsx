import { PixelIcon } from '../components/ui/PixelIcon.js';
import { PixelText } from '../components/ui/PixelText.js';
import { STAR_PULSE_MS } from '../constants.js';
import { pulseIsFresh, useRewardPulses } from './rewardStore.js';

/**
 * A character's stars: the star and the number, in the star colour. When the total just
 * changed (anywhere), the star pops up for a star given, with a sparkle, or sags gently for
 * one taken. Reduced motion turns the animations off in CSS.
 */
export function StarCount({
  characterId,
  stars,
  scale = 1,
  className = '',
}: {
  characterId: string | undefined;
  stars: number;
  /** CSS pixels per icon pixel (whole numbers). */
  scale?: number;
  className?: string;
}) {
  const pulse = useRewardPulses()[characterId ?? ''];
  const fresh = pulseIsFresh(pulse, STAR_PULSE_MS);
  const motion = !fresh ? '' : pulse.delta > 0 ? 'star-give' : 'star-take';
  return (
    <span
      className={`inline-flex items-center gap-2 ${className}`}
      style={{ color: 'var(--color-star)' }}
      data-testid="star-count"
      data-stars={stars}
      title={`${stars} ${stars === 1 ? 'star' : 'stars'}`}
    >
      <span key={fresh ? pulse.seq : 0} className={`relative inline-flex ${motion}`}>
        <PixelIcon name="star" scale={scale} />
        {fresh && pulse.delta > 0 && (
          <span
            key={pulse.seq}
            className="star-sparkle absolute -top-2 -right-2"
            aria-hidden="true"
          >
            <PixelIcon name="plus" scale={1} />
          </span>
        )}
      </span>
      <PixelText text={String(stars)} scale={scale} />
    </span>
  );
}
