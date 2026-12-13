/**
 * Standalone login sessions, kept server side in ~/.pixel-agents/sessions (0600).
 *
 * The cookie is a random token; only its SHA-256 is stored, and that hash is the
 * id the Security dialog lists and revokes by. Each record carries the version of
 * the password it was opened under, so a changed or reset password ends them all.
 * The file is read afresh every time and an unreadable one holds no session.
 *
 * shortcut: two servers writing at once can lose an update (a login to redo);
 * lock the file if several servers ever share a busy office.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  SERVER_JSON_DIR,
  SESSION_IDLE_MS,
  SESSION_MAX_AGE_MS,
  SESSION_MAX_COUNT,
  SESSION_TOUCH_MS,
  SESSION_USER_AGENT_MAX_LENGTH,
  SESSIONS_FILE_NAME,
} from './constants.js';

export interface SessionRecord {
  id: string;
  passwordVersion: string;
  userAgent: string;
  ip: string;
  createdAt: number;
  lastSeenAt: number;
}

export function authFile(name: string): string {
  return path.join(os.homedir(), SERVER_JSON_DIR, name);
}

/** tmp + rename, mode 0600: never a torn or readable record. */
export function writeSecretFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.rmSync(`${file}.tmp`, { force: true });
  fs.writeFileSync(`${file}.tmp`, content, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

export const sessionId = (token: string): string =>
  crypto.createHash('sha256').update(token).digest('hex');

/** The sessions still good under the current password. */
export function liveSessions(passwordVersion: string): SessionRecord[] {
  try {
    const records = JSON.parse(
      fs.readFileSync(authFile(SESSIONS_FILE_NAME), 'utf-8'),
    ) as SessionRecord[];
    const now = Date.now();
    return records.filter(
      (s) =>
        s.passwordVersion === passwordVersion &&
        now - s.createdAt < SESSION_MAX_AGE_MS &&
        now - s.lastSeenAt < SESSION_IDLE_MS,
    );
  } catch {
    return [];
  }
}

function save(sessions: SessionRecord[]): void {
  writeSecretFile(authFile(SESSIONS_FILE_NAME), JSON.stringify(sessions));
}

/** Open a session and return its cookie token. */
export function createSession(passwordVersion: string, ip: string, userAgent: string): string {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const others = liveSessions(passwordVersion)
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    .slice(0, SESSION_MAX_COUNT - 1);
  save([
    ...others,
    {
      id: sessionId(token),
      passwordVersion,
      userAgent: userAgent.slice(0, SESSION_USER_AGENT_MAX_LENGTH),
      ip,
      createdAt: now,
      lastSeenAt: now,
    },
  ]);
  return token;
}

/** Whether the session is live, noting that it was just used. */
export function touchSession(passwordVersion: string, id: string): boolean {
  const sessions = liveSessions(passwordVersion);
  const session = sessions.find((s) => s.id === id);
  if (!session) return false;
  if (Date.now() - session.lastSeenAt >= SESSION_TOUCH_MS) {
    session.lastSeenAt = Date.now();
    try {
      save(sessions);
    } catch (err) {
      console.error(`[Pixel Agents] Could not save the sessions: ${String(err)}`);
    }
  }
  return true;
}

/** End the sessions `ends` picks. Throws when that can't be written. */
export function removeSessions(passwordVersion: string, ends: (id: string) => boolean): void {
  save(liveSessions(passwordVersion).filter((s) => !ends(s.id)));
}

export function forgetSessions(): void {
  fs.rmSync(authFile(SESSIONS_FILE_NAME), { force: true });
}

/** "Firefox on Linux", from a User-Agent. Order matters: Chrome also says
 *  Safari, Edge also says Chrome, Android also says Linux. */
export function deviceName(userAgent: string): string {
  const pick = (names: Array<[RegExp, string]>) => names.find(([re]) => re.test(userAgent))?.[1];
  const browser = pick([
    [/Edg(e|A|iOS)?\//, 'Edge'],
    [/OPR\//, 'Opera'],
    [/Firefox\/|FxiOS\//, 'Firefox'],
    [/Chrome\/|CriOS\//, 'Chrome'],
    [/Safari\//, 'Safari'],
  ]);
  const system = pick([
    [/iPhone/, 'iPhone'],
    [/iPad/, 'iPad'],
    [/Android/, 'Android'],
    [/Windows/, 'Windows'],
    [/Mac OS X|Macintosh/, 'macOS'],
    [/CrOS/, 'ChromeOS'],
    [/Linux/, 'Linux'],
  ]);
  return [browser ?? 'Unknown browser', system].filter(Boolean).join(' on ');
}
