import { useEffect, useState } from 'react';

import { transport } from '../transport/index.js';
import type { TransportState } from '../transport/types.js';
import { PixelText } from './ui/PixelText.js';

const STATE_LABELS: Partial<Record<TransportState, string>> = {
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  disconnected: 'Disconnected',
};

/**
 * Standalone connection status badge. Renders nothing while connected (the happy
 * path, and always in VS Code where the transport is permanently connected), so
 * it is invisible unless the WebSocket drops in standalone mode. Modeled on
 * VersionIndicator's absolute-overlay + pixel-panel convention.
 */
export function ConnectionIndicator() {
  const [state, setState] = useState<TransportState>(transport.state);
  // The server said it was stopping (standalone): how many agent sessions it stopped.
  const [stopped, setStopped] = useState<number | null>(null);

  useEffect(() => {
    // Re-read on mount in case the state changed before this subscribed.
    setState(transport.state);
    const offState = transport.onStateChange((next) => {
      setState(next);
      if (next === 'connected') setStopped(null);
    });
    const offMessage = transport.onMessage((msg) => {
      if (msg.type === 'serverStopping') setStopped(msg.sessions);
    });
    return () => {
      offState();
      offMessage();
    };
  }, []);

  if (state === 'connected') return null;

  const label =
    stopped === null
      ? (STATE_LABELS[state] ?? 'Disconnected')
      : stopped === 0
        ? 'Server stopped. Reconnecting…'
        : `Server stopped, and ${stopped === 1 ? 'its agent session' : `its ${stopped} agent sessions`} with it: back asleep when it restarts. Reconnecting…`;
  const dotClass = state === 'connecting' ? 'bg-status-permission' : 'bg-status-error';

  return (
    <div className="absolute mobile-safe-top left-1/2 -translate-x-1/2 z-20 pixel-panel py-6 px-12 flex items-center gap-8 text-sm">
      <span className={`w-8 h-8 rounded-full inline-block shrink-0 ${dotClass} pixel-pulse`} />
      <PixelText text={label} />
    </div>
  );
}
