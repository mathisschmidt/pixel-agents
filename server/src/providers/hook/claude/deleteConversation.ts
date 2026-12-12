import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** A Claude session id: a UUID (the only names this ever deletes under). */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Delete a Claude Code session for good: its transcript
 * (`~/.claude/projects/<project>/<id>.jsonl`) and what the CLI keeps under the
 * session's id — the folder beside the transcript (sub-agent transcripts,
 * large tool results), its file history, its shell environment and its todo
 * lists. Only paths named after the session id are touched, and the
 * transcript goes last, so a failure part-way leaves the conversation listed
 * (and deletable again) rather than half-gone and invisible. Throws when the
 * transcript could not be removed.
 */
export function deleteConversation(transcriptPath: string): void {
  const sessionId = path.basename(transcriptPath, '.jsonl');
  if (!SESSION_ID.test(sessionId) || !transcriptPath.endsWith('.jsonl')) {
    throw new Error(`Not a Claude session transcript: ${transcriptPath}`);
  }
  const claudeDir = path.join(os.homedir(), '.claude');
  const beside = [
    path.join(path.dirname(transcriptPath), sessionId),
    path.join(claudeDir, 'file-history', sessionId),
    path.join(claudeDir, 'session-env', sessionId),
    ...todoFiles(path.join(claudeDir, 'todos'), sessionId),
  ];
  for (const target of beside) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch (err) {
      console.warn(`[Pixel Agents] Could not remove ${target}:`, err);
    }
  }
  fs.rmSync(transcriptPath);
}

/** The session's todo lists: `<id>-agent-<id>.json` and the like. */
function todoFiles(todosDir: string, sessionId: string): string[] {
  try {
    return fs
      .readdirSync(todosDir)
      .filter((name) => name.startsWith(`${sessionId}-`) && name.endsWith('.json'))
      .map((name) => path.join(todosDir, name));
  } catch {
    return [];
  }
}
