/**
 * Ctrl+C in the terminal running the server stops every agent session it runs. With some
 * running, the first press only says so; a second one within QUIT_CONFIRM_WINDOW_MS quits.
 * With none (or none that would stop), the first press quits.
 */

import { QUIT_CONFIRM_WINDOW_MS } from './constants.js';

export type QuitVerdict = 'quit' | 'warn';

export class QuitGuard {
  private warnedAt: number | null = null;

  constructor(
    /** How many agent sessions quitting would stop. */
    private readonly liveSessions: () => number,
    private readonly windowMs = QUIT_CONFIRM_WINDOW_MS,
    private readonly now: () => number = Date.now,
  ) {}

  /** A Ctrl+C: quit now, or warn first. */
  press(): QuitVerdict {
    const at = this.now();
    if (this.liveSessions() === 0) return 'quit';
    if (this.warnedAt !== null && at - this.warnedAt <= this.windowMs) return 'quit';
    this.warnedAt = at;
    return 'warn';
  }
}

/** What the terminal says when a Ctrl+C only warns. */
export function quitWarning(sessions: number, windowMs = QUIT_CONFIRM_WINDOW_MS): string {
  const them = sessions === 1 ? '1 agent session is' : `${sessions} agent sessions are`;
  return [
    '',
    `  ${them} running. Quitting stops ${sessions === 1 ? 'it' : 'them'}: ${
      sessions === 1 ? 'its session is' : 'their sessions are'
    } kept, and ${sessions === 1 ? 'it comes' : 'they come'} back asleep next time.`,
    `  Press Ctrl+C again within ${Math.round(windowMs / 1000)} s to quit.`,
    '',
  ].join('\n');
}
