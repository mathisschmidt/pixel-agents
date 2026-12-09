/**
 * "A prompt was sent to this agent": the Enter key typed into its terminal (not a newline
 * inside a paste, which only adds a line). The office makes its character run to its desk.
 * Pure detection plus a tiny listener list, so the terminal pane and the key bar report the
 * same way and App listens once.
 */

const PASTE_START = '\x1b[200~';

/** Whether bytes typed into a terminal submit what is in its input line. Enter does; a line
 *  break does not: backslash+Enter (the key bar's ↵) or Alt+Enter, nor a paste's newlines. */
export function submitsPrompt(data: string): boolean {
  if (!data.includes('\r') || data.includes(PASTE_START)) return false;
  return !data.endsWith('\\\r') && !data.endsWith('\x1b\r');
}

const listeners = new Set<(agentId: number) => void>();

/** Report bytes typed into `agentId`'s terminal. */
export function noteTerminalInput(agentId: number, data: string): void {
  if (!submitsPrompt(data)) return;
  for (const listener of listeners) listener(agentId);
}

/** Hear every prompt sent from a terminal of this office. */
export function onPromptSubmitted(listener: (agentId: number) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
