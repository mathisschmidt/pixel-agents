import { timeAgo } from '../conversations/timeAgo.js';

/** "5m ago", or the date timeAgo gives for older ones. */
export const ago = (at: number): string => {
  const when = timeAgo(at, Date.now());
  return /^\d+[mhd]$/.test(when) ? `${when} ago` : when;
};
