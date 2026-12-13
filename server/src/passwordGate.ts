/**
 * The standalone server's mandatory password.
 *
 * A client without a session gets nothing until it logs in (POST /api/login),
 * which hands it a session cookie. The first password is chosen with a one-time
 * setup code the CLI prints on the host (POST /api/setup). Both records live in
 * ~/.pixel-agents (0600) and are read afresh every time, so `--reset-auth` on
 * the host is the recovery path and a running server follows it.
 *
 * Sessions are stateless: `<expiry>.<HMAC(record secret, expiry)>`. Setting a
 * password mints a new secret, so changing or resetting it ends every session,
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
  SETUP_CODE_ALPHABET,
  SETUP_CODE_FILE_NAME,
  SETUP_CODE_LENGTH,
  SETUP_CODE_TTL_MS,
} from './constants.js';
import { timingSafeStringEqual } from './wsAuth.js';

const scrypt = promisify<string, Buffer, number, Buffer>(crypto.scrypt);
const HASH_BYTES = 32;

interface PasswordRecord {
  salt: string;
  hash: string;
  secret: string;
}

function authFile(name: string): string {
  return path.join(os.homedir(), SERVER_JSON_DIR, name);
}
const passwordFile = () => authFile(PASSWORD_FILE_NAME);
const setupCodeFile = () => authFile(SETUP_CODE_FILE_NAME);

/** tmp + rename, mode 0600: never a torn or readable record. */
function writeSecretFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.rmSync(`${file}.tmp`, { force: true });
  fs.writeFileSync(`${file}.tmp`, content, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

/** Case, spaces and dashes don't matter when the code is typed. */
function hashSetupCode(code: string): string {
  return crypto
    .createHash('sha256')
    .update(code.toUpperCase().replace(/[\s-]/g, ''))
    .digest('base64');
}

/** Mint the one-time code that lets its holder choose the password, replacing
 *  any earlier one. Only its hash is stored. */
export function createSetupCode(): string {
  const code = Array.from(
    { length: SETUP_CODE_LENGTH },
    () => SETUP_CODE_ALPHABET[crypto.randomInt(SETUP_CODE_ALPHABET.length)],
  ).join('');
  writeSecretFile(
    setupCodeFile(),
    JSON.stringify({ hash: hashSetupCode(code), expiresAt: Date.now() + SETUP_CODE_TTL_MS }),
  );
  return code.replace(/(.{4})(?=.)/g, '$1-');
}

function checkSetupCode(code: string): 'ok' | 'wrong' | 'expired' {
  try {
    const record = JSON.parse(fs.readFileSync(setupCodeFile(), 'utf-8')) as {
      hash?: string;
      expiresAt?: number;
    };
    if (!record.hash || !(Number(record.expiresAt) > Date.now())) return 'expired';
    return timingSafeStringEqual(hashSetupCode(code), record.hash) ? 'ok' : 'wrong';
  } catch {
    return 'expired';
  }
}

function passwordLengthError(password: string): string | null {
  return password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH
    ? `The password must be ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters.`
    : null;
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

/** Forget the password and any pending setup code (the host-side recovery). */
export function resetAuth(): void {
  fs.rmSync(passwordFile(), { force: true });
  fs.rmSync(setupCodeFile(), { force: true });
}

export function passwordIsSet(): boolean {
  return readRecord() !== null;
}

function sign(secret: string, expiry: string): string {
  return crypto.createHmac('sha256', secret).update(expiry).digest('base64url');
}

function newSession(secret: string): string {
  const expiry = String(Date.now() + SESSION_MAX_AGE_MS);
  return `${expiry}.${sign(secret, expiry)}`;
}

export class PasswordGate {
  private readonly listeners = new Set<() => void>();
  private readonly attempts = new Map<string, { count: number; resetAt: number }>();
  private seen = this.version();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor() {
    // Catches a change made outside this server (--reset-auth, another server).
    this.timer = setInterval(() => this.check(), PASSWORD_POLL_INTERVAL_MS);
    this.timer.unref();
  }

  dispose(): void {
    clearInterval(this.timer);
    this.listeners.clear();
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

  /** Returns why not, or null once it is on disk. */
  private async set(password: string): Promise<string | null> {
    const invalid = passwordLengthError(password);
    if (invalid) return invalid;
    try {
      const salt = crypto.randomBytes(16);
      const record: PasswordRecord = {
        salt: salt.toString('base64'),
        hash: (await scrypt(password, salt, HASH_BYTES)).toString('base64'),
        secret: crypto.randomBytes(32).toString('base64'),
      };
      writeSecretFile(passwordFile(), JSON.stringify(record));
    } catch (err) {
      console.error(
        `[Pixel Agents] Could not save the password: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 'Could not save the password (see the server log).';
    }
    this.check();
    return null;
  }

  /** Change the password of a logged-in client, who proves the current one. */
  async change(address: string, current: string, next: string): Promise<string | null> {
    const proof = await this.login(address, current);
    if (proof === 'limited') return 'Too many attempts. Wait a minute.';
    if (proof === 'wrong') return 'Wrong current password.';
    return this.set(next);
  }

  /** First setup: the code from the host's terminal buys the right to choose
   *  the password, once. */
  async setup(
    address: string,
    code: string,
    password: string,
  ): Promise<{ session: string } | 'wrong' | 'expired' | 'limited' | 'invalid' | 'exists'> {
    if (passwordIsSet()) return 'exists';
    if (passwordLengthError(password)) return 'invalid';
    if (!this.countAttempt(address)) return 'limited';
    const verdict = checkSetupCode(code);
    if (verdict !== 'ok') return verdict;
    // Spent before the slow hash, so a second request can't use it too.
    fs.rmSync(setupCodeFile(), { force: true });
    if (await this.set(password)) return 'expired';
    const record = readRecord();
    return record ? { session: newSession(record.secret) } : 'expired';
  }

  /** False once `address` has used up its attempts for this window. */
  private countAttempt(address: string): boolean {
    const now = Date.now();
    for (const [key, entry] of this.attempts) {
      if (entry.resetAt <= now) this.attempts.delete(key);
    }
    const entry = this.attempts.get(address) ?? { count: 0, resetAt: now + LOGIN_WINDOW_MS };
    if (entry.count >= LOGIN_MAX_ATTEMPTS) return false;
    entry.count++;
    this.attempts.set(address, entry);
    return true;
  }

  /** One login attempt from `address`: the Set-Cookie value's session, or why not.
   *  Attempts are counted BEFORE the slow hash, so parallel guesses can't slip by. */
  async login(
    address: string,
    password: string,
  ): Promise<{ session: string } | 'wrong' | 'limited'> {
    if (!this.countAttempt(address)) return 'limited';

    const record = readRecord();
    if (!record?.hash || password.length > PASSWORD_MAX_LENGTH) return 'wrong';
    const hash = await scrypt(password, Buffer.from(record.salt, 'base64'), HASH_BYTES);
    if (!timingSafeStringEqual(hash.toString('base64'), record.hash)) return 'wrong';
    this.attempts.delete(address);
    return { session: newSession(record.secret) };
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
