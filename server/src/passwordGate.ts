/**
 * Optional password protection for the standalone server.
 *
 * With a password set, a client without the server token gets nothing until it
 * logs in (POST /api/login), which hands it a session cookie. The record lives
 * in ~/.pixel-agents/password (0600, beside the server token) and is read
 * afresh every time, so removing the file on the host is the recovery path.
 *
 * Sessions are stateless: `<expiry>.<HMAC(record secret, expiry)>`. Setting a
 * password mints a new secret, so changing or removing it ends every session,
 * while a server restart ends none.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';

import {
  LOGIN_MAX_ATTEMPTS,
  LOGIN_WINDOW_MS,
  PASSWORD_FILE_NAME,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLL_INTERVAL_MS,
  SERVER_JSON_DIR,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_MS,
} from './constants.js';
import { timingSafeStringEqual } from './wsAuth.js';

const scrypt = promisify<string, Buffer, number, Buffer>(crypto.scrypt);
const HASH_BYTES = 32;

interface PasswordRecord {
  salt: string;
  hash: string;
  secret: string;
}

function passwordFile(): string {
  return path.join(os.homedir(), SERVER_JSON_DIR, PASSWORD_FILE_NAME);
}

/** The record, or null when no password is set. A file that exists but can't be
 *  read or parsed fails CLOSED: a record nothing matches. */
function readRecord(): PasswordRecord | null {
  try {
    const record = JSON.parse(fs.readFileSync(passwordFile(), 'utf-8')) as PasswordRecord;
    if (record.salt && record.hash && record.secret) return record;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
  }
  return { salt: '', hash: '', secret: 'unreadable' };
}

/** Delete the password (the host-side recovery path). True when there was one. */
export function removePasswordFile(): boolean {
  const existed = fs.existsSync(passwordFile());
  fs.rmSync(passwordFile(), { force: true });
  return existed;
}

function sign(secret: string, expiry: string): string {
  return crypto.createHmac('sha256', secret).update(expiry).digest('base64url');
}

export class PasswordGate {
  private readonly listeners = new Set<() => void>();
  private readonly attempts = new Map<string, { count: number; resetAt: number }>();
  private seen = this.version();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor() {
    // Catches a change made outside this server (--remove-password, another server).
    this.timer = setInterval(() => this.check(), PASSWORD_POLL_INTERVAL_MS);
    this.timer.unref();
  }

  dispose(): void {
    clearInterval(this.timer);
    this.listeners.clear();
  }

  enabled(): boolean {
    return readRecord() !== null;
  }

  /** Changes whenever the password does ('' = none). A connection that logged in
   *  under another version has lost its session. */
  version(): string {
    return readRecord()?.secret ?? '';
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private check(): void {
    const version = this.version();
    if (version === this.seen) return;
    this.seen = version;
    for (const listener of this.listeners) listener();
  }

  /** Set, change ('' removes). Returns why not, or null once it is on disk. */
  async set(password: string): Promise<string | null> {
    try {
      if (password === '') {
        removePasswordFile();
      } else {
        if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
          return `The password must be ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters.`;
        }
        const salt = crypto.randomBytes(16);
        const record: PasswordRecord = {
          salt: salt.toString('base64'),
          hash: (await scrypt(password, salt, HASH_BYTES)).toString('base64'),
          secret: crypto.randomBytes(32).toString('base64'),
        };
        const file = passwordFile();
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.rmSync(`${file}.tmp`, { force: true });
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(record), { mode: 0o600 });
        fs.renameSync(`${file}.tmp`, file);
      }
    } catch (err) {
      console.error(
        `[Pixel Agents] Could not save the password: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 'Could not save the password (see the server log).';
    }
    this.check();
    return null;
  }

  /** One login attempt from `address`: the Set-Cookie value's session, or why not.
   *  Attempts are counted BEFORE the slow hash, so parallel guesses can't slip by. */
  async login(
    address: string,
    password: string,
  ): Promise<{ session: string } | 'wrong' | 'limited'> {
    const now = Date.now();
    for (const [key, entry] of this.attempts) {
      if (entry.resetAt <= now) this.attempts.delete(key);
    }
    const entry = this.attempts.get(address) ?? { count: 0, resetAt: now + LOGIN_WINDOW_MS };
    if (entry.count >= LOGIN_MAX_ATTEMPTS) return 'limited';
    entry.count++;
    this.attempts.set(address, entry);

    const record = readRecord();
    if (!record?.hash || password.length > PASSWORD_MAX_LENGTH) return 'wrong';
    const hash = await scrypt(password, Buffer.from(record.salt, 'base64'), HASH_BYTES);
    if (!timingSafeStringEqual(hash.toString('base64'), record.hash)) return 'wrong';
    this.attempts.delete(address);
    const expiry = String(now + SESSION_MAX_AGE_MS);
    return { session: `${expiry}.${sign(record.secret, expiry)}` };
  }

  /** Whether a request's Cookie header carries a live session of the current password. */
  hasSession(cookieHeader: string | undefined): boolean {
    const record = readRecord();
    if (!record?.hash) return false;
    const prefix = `${SESSION_COOKIE_NAME}=`;
    return (cookieHeader ?? '').split(';').some((part) => {
      const cookie = part.trim();
      if (!cookie.startsWith(prefix)) return false;
      const [expiry = '', signature = ''] = cookie.slice(prefix.length).split('.');
      return (
        Number(expiry) > Date.now() && timingSafeStringEqual(signature, sign(record.secret, expiry))
      );
    });
  }
}
