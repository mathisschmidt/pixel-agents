import * as fs from 'fs';
import * as path from 'path';

import { isRecord } from '../../core/src/isRecord.js';
import type {
  Conversation,
  Directory,
  DirectoryConversations,
  FoundConversation,
} from '../../core/src/messages.js';
import type { HookProvider } from '../../core/src/provider.js';
import type { AgentStateStore } from './agentStateStore.js';
import {
  CONVERSATION_QUERY_MAX_CHARS,
  CONVERSATIONS_LIMIT_ENTRIES_MAX,
  CONVERSATIONS_LIMIT_MAX,
  CONVERSATIONS_PER_DIRECTORY,
  NEW_CONVERSATION_TITLE,
} from './constants.js';
import { transcriptSuffix } from './directorySuggestions.js';
import type { AgentState } from './types.js';

/**
 * The sidebar's recent conversations: each Directory's newest transcripts,
 * titled the way the coding agent titles them. A past conversation belongs to no
 * character (whichever free one resumes it); a live one shows who is on it.
 *
 * The transcripts are the coding agent's (found through the provider).
 */

/**
 * Whether `agent` runs its own session, not one it shares with its Lead:
 * background-spawn children and inline Teammates carry the Lead's session id,
 * and must not take over the Lead's entry. A Teammate with a session of its
 * own (an implicit-team or tmux one) runs it.
 */
function runsOwnSession(agent: AgentState, store: AgentStateStore): boolean {
  if (agent.spawnToolUseId) return false;
  if (agent.leadAgentId === undefined) return true;
  return store.get(agent.leadAgentId)?.sessionId !== agent.sessionId;
}

function sessionDirsFor(provider: HookProvider, directoryPath: string): string[] {
  return provider.getSessionDirs?.(directoryPath) ?? [];
}

/** Where a session's transcript is (or will be) under one of the provider's session dirs. */
export function transcriptFile(provider: HookProvider, dir: string, sessionId: string): string {
  return (
    provider.sessionFiles?.file(dir, sessionId) ??
    path.join(dir, `${sessionId}${transcriptSuffix(provider.sessionFilePattern)}`)
  );
}

/** A session's transcript in the Directory at `directoryPath`, if it exists.
 *  The provider's `sessionFilePattern` names transcripts: `*` is the session id. */
export function findTranscript(
  provider: HookProvider,
  directoryPath: string,
  sessionId: string,
): string | undefined {
  return sessionDirsFor(provider, directoryPath)
    .map((dir) => transcriptFile(provider, dir, sessionId))
    .find((file) => fs.existsSync(file));
}

/** An agent in the office, as the list needs it: which one runs a session and who wears it. */
export interface LiveSession {
  agentId: number;
  palette?: number;
  repeat?: number;
}

/** Which agent in the office runs each session (keyed by session id). */
export function liveSessions(store: AgentStateStore): Map<string, LiveSession> {
  // Children and inline Teammates share their lead's session: the lead runs it.
  return new Map(
    [...store]
      .filter(([, agent]) => runsOwnSession(agent, store))
      .map(([id, agent]) => [
        agent.sessionId,
        { agentId: id, palette: agent.palette, repeat: agent.repeat },
      ]),
  );
}

/** A resumable session id: a UUID, never anything a CLI could read as a flag. */
const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What resuming a conversation needs, checked. */
export interface ResumeRequest {
  sessionId: string;
  directoryPath: string;
  transcript: string;
}

/**
 * A `resumeConversation` request, or null when there is nothing to resume:
 * the provider lists no conversations (only one that names them is asked to
 * resume one, see HookProvider.buildLaunchCommand), the id isn't a UUID (it
 * becomes a CLI argument), the Directory isn't a string, an agent in the
 * office already runs the session, or its transcript doesn't exist.
 */
export function resumeRequest(
  store: AgentStateStore,
  provider: HookProvider,
  msg: { sessionId?: unknown; directoryPath?: unknown },
): ResumeRequest | null {
  if (!provider.conversationTitle || !provider.buildLaunchCommand) return null;
  const { sessionId, directoryPath } = msg;
  if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) return null;
  if (typeof directoryPath !== 'string') return null;
  // Already in the office: nothing to bring back.
  if ([...store].some(([, agent]) => agent.sessionId === sessionId)) return null;
  const transcript = findTranscript(provider, directoryPath, sessionId);
  if (!transcript) return null;
  return { sessionId, directoryPath, transcript };
}

/**
 * Delete a past conversation (`deleteConversation`): its transcript and what the
 * provider keeps beside it and its cached title. Returns
 * null when deleted, else why not: the provider deletes nothing, the id isn't a
 * UUID, an agent in the office runs the session (asleep ones too: a wake
 * resumes it), or its transcript is gone.
 */
export function deleteConversation(
  store: AgentStateStore,
  provider: HookProvider,
  msg: { sessionId?: unknown; directoryPath?: unknown },
): string | null {
  if (!provider.deleteConversation) return 'This coding agent’s conversations can’t be deleted.';
  const { sessionId, directoryPath } = msg;
  if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) {
    return 'Not a conversation.';
  }
  if (typeof directoryPath !== 'string') return 'Not a conversation.';
  if ([...store].some(([, agent]) => agent.sessionId === sessionId)) {
    return 'An agent in the office is running it: close the agent first.';
  }
  const transcript = findTranscript(provider, directoryPath, sessionId);
  if (!transcript) return 'It is already gone.';
  try {
    provider.deleteConversation(transcript);
  } catch (err) {
    console.error('[Pixel Agents] Failed to delete conversation:', err);
    return 'Its transcript could not be deleted.';
  }
  titleCache.delete(transcript);
  return null;
}

/** A transcript as the listing sees it. */
export interface TranscriptFile {
  path: string;
  size: number;
  mtimeMs: number;
}

/**
 * Titles already read, by transcript path, with the size and mtime they were
 * read at. A title is a function of the file, so an entry is used only while
 * both still match (any write changes them). Untitled results are kept too, or
 * every untitled session would be re-read on each listing. A listing drops
 * the entries of transcripts it no longer finds (a search shares them).
 */
const titleCache = new Map<string, { size: number; mtimeMs: number; title: string | undefined }>();

function cachedTitle(provider: HookProvider, file: TranscriptFile): string | undefined {
  const hit = titleCache.get(file.path);
  if (hit && hit.size === file.size && hit.mtimeMs === file.mtimeMs) return hit.title;
  const title = provider.conversationTitle?.(file.path);
  titleCache.set(file.path, { size: file.size, mtimeMs: file.mtimeMs, title });
  return title;
}

/** Every transcript of a Directory, newest first. */
export function directoryTranscripts(
  directory: Directory,
  provider: HookProvider,
): TranscriptFile[] {
  const suffix = transcriptSuffix(provider.sessionFilePattern);
  const files =
    provider.sessionFiles?.list(directory.path) ??
    sessionDirsFor(provider, directory.path).flatMap((dir) => transcriptsIn(dir, suffix));
  return files.flatMap(statTranscript).sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** A transcript as a listed conversation, or null when it has no title (a
 *  past session that never got a prompt; a running one is "New conversation"). */
function conversationOf(
  file: TranscriptFile,
  provider: HookProvider,
  live: ReadonlyMap<string, LiveSession>,
): Conversation | null {
  const sessionId =
    provider.sessionFiles?.sessionId(file.path) ??
    path.basename(file.path, transcriptSuffix(provider.sessionFilePattern));
  const running = live.get(sessionId);
  const title = cachedTitle(provider, file) ?? (running && NEW_CONVERSATION_TITLE);
  if (!title) return null;
  return {
    sessionId,
    title,
    updatedAt: file.mtimeMs,
    // Only a live session has a character (who is on it); a past one belongs to none.
    palette: running?.palette,
    repeat: running?.repeat,
    agentId: running?.agentId,
  };
}

/** How many past conversations a Directory lists: its `limits` entry, within
 *  bounds, else CONVERSATIONS_PER_DIRECTORY. */
export function conversationLimitsFrom(limits: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (!Array.isArray(limits)) return out;
  for (const entry of limits.slice(0, CONVERSATIONS_LIMIT_ENTRIES_MAX)) {
    if (!isRecord(entry) || typeof entry.directoryPath !== 'string') continue;
    const count = entry.count;
    if (typeof count !== 'number' || !Number.isInteger(count)) continue;
    out.set(entry.directoryPath, clampLimit(count));
  }
  return out;
}

function clampLimit(count: number): number {
  return Math.min(Math.max(count, 1), CONVERSATIONS_LIMIT_MAX);
}

/**
 * Each Directory's newest conversations: the ones an agent in the office is
 * running (with its id; titled "New conversation" until
 * the coding agent titles it) and past ones, by when they were last written,
 * at most the Directory's `limits` entry (else CONVERSATIONS_PER_DIRECTORY)
 * of them all told; `more` says older ones exist. A past one without a title
 * (a session that never got a prompt) is left out.
 */
export function listConversations(
  directories: readonly Directory[],
  provider: HookProvider,
  live: ReadonlyMap<string, LiveSession>,
  limits: ReadonlyMap<string, number> = new Map(),
): DirectoryConversations[] {
  const found = new Set<string>();
  const listed = directories.map((directory): DirectoryConversations => {
    const limit = limits.get(directory.path) ?? CONVERSATIONS_PER_DIRECTORY;
    const conversations: Conversation[] = [];
    let more = false;
    for (const file of directoryTranscripts(directory, provider)) {
      found.add(file.path);
      // Past the cap, titles are read only until one says there are more.
      if (conversations.length >= limit) {
        if (!more) more = conversationOf(file, provider, live) !== null;
        continue;
      }
      const conversation = conversationOf(file, provider, live);
      if (conversation) conversations.push(conversation);
    }
    return {
      name: directory.name,
      path: directory.path,
      conversations,
      ...(more ? { more } : {}),
    };
  });
  for (const cached of titleCache.keys()) if (!found.has(cached)) titleCache.delete(cached);
  return listed;
}

/** What a search asks for. */
export interface ConversationQuery {
  query: string;
  /** Only this Directory's (else every Directory's). */
  directoryPath?: string;
  limit: number;
}

/** A `searchConversations` request, checked; null when malformed. */
export function conversationQueryFrom(msg: {
  query?: unknown;
  directoryPath?: unknown;
  limit?: unknown;
}): ConversationQuery | null {
  if (typeof msg.query !== 'string' || typeof msg.limit !== 'number') return null;
  if (!Number.isInteger(msg.limit)) return null;
  if (msg.directoryPath !== undefined && typeof msg.directoryPath !== 'string') return null;
  return {
    query: msg.query.slice(0, CONVERSATION_QUERY_MAX_CHARS),
    ...(msg.directoryPath !== undefined ? { directoryPath: msg.directoryPath } : {}),
    limit: clampLimit(msg.limit),
  };
}

/** Whether `title` holds every word of `query` (any case). */
export function titleMatches(title: string, query: string): boolean {
  const lower = title.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => lower.includes(word));
}

/**
 * The conversations whose title matches `query` (titleMatches), across every
 * Directory or the one asked for, newest first, at most `limit`; `more`: at
 * least one more matches. A session listed under two Directories counts once.
 */
export function searchConversations(
  directories: readonly Directory[],
  provider: HookProvider,
  live: ReadonlyMap<string, LiveSession>,
  { query, directoryPath, limit }: ConversationQuery,
): { results: FoundConversation[]; more: boolean } {
  const files = directories
    .filter((d) => directoryPath === undefined || d.path === directoryPath)
    .flatMap((directory) =>
      directoryTranscripts(directory, provider).map((file) => ({ file, directory })),
    )
    .sort((a, b) => b.file.mtimeMs - a.file.mtimeMs);
  const results: FoundConversation[] = [];
  const sessions = new Set<string>();
  for (const { file, directory } of files) {
    const conversation = conversationOf(file, provider, live);
    if (!conversation || sessions.has(conversation.sessionId)) continue;
    if (!titleMatches(conversation.title, query)) continue;
    if (results.length === limit) return { results, more: true };
    sessions.add(conversation.sessionId);
    results.push({ directoryPath: directory.path, directoryName: directory.name, conversation });
  }
  return { results, more: false };
}

/** A project dir's transcripts: its files ending in `suffix`. */
function transcriptsIn(projectDir: string, suffix: string): string[] {
  try {
    return fs
      .readdirSync(projectDir)
      .filter((name) => name.endsWith(suffix))
      .map((name) => path.join(projectDir, name));
  } catch {
    return [];
  }
}

function statTranscript(file: string): TranscriptFile[] {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? [{ path: file, size: stat.size, mtimeMs: stat.mtimeMs }] : [];
  } catch {
    return []; // Gone between the listing and the stat.
  }
}
