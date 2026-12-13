/**
 * The standalone server's mandatory password.
 *
 * A client without a session gets nothing until it logs in (POST /api/login),
 * which hands it a session cookie. The first password is chosen with a one-time
 * setup code the CLI prints on the host (POST /api/setup). Both records live in
 * ~/.pixel-agents (0600) and are read afresh every time, so `--reset-auth` on
 * the host is the recovery path and a running server follows it.
 *
 * Sessions are server side (sessionStore.ts). `secret` is the password's version:
 * setting a password mints a new one, so changing or resetting it ends every
 * session, while a server restart ends none.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import { promisify } from 'util';

import { LOGIN_CODE_REQUIRED, LOGIN_WRONG_CODE } from '../../core/src/constants.js';
import {
  LOGIN_FORGET_MS,
  LOGIN_MAX_ATTEMPTS,
  LOGIN_MAX_LOCK_MS,
  LOGIN_MAX_TRACKED_ADDRESSES,
  LOGIN_WINDOW_MS,
  PASSWORD_FILE_NAME,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLL_INTERVAL_MS,
  SESSION_COOKIE_NAME,
  SETUP_CODE_FILE_NAME,
  SETUP_CODE_LENGTH,
  SETUP_CODE_TTL_MS,
} from './constants.js';
import { logLogin } from './loginLog.js';
import {
  forgetPasskeys,
  LoginChallenges,
  type Passkey,
  passkeys,
  type RelyingParty,
  removePasskey,
} from './passkeys.js';
import {
  authFile,
  createSession,
  forgetSessions,
  liveSessions,
  removeSessions,
  sessionId,
  type SessionRecord,
  touchSession,
  writeSecretFile,
} from './sessionStore.js';
import { enableTotp, forgetTotp, newTotpSecret, spendTotpCode, totpRecoveryLeft } from './totp.js';
import { hashCode, randomCode } from './typedCode.js';
import { timingSafeStringEqual } from './wsAuth.js';

const scrypt = promisify<string, Buffer, number, Buffer>(crypto.scrypt);
const HASH_BYTES = 32;

interface PasswordRecord {
  salt: string;
  hash: string;
  secret: string;
}

const passwordFile = () => authFile(PASSWORD_FILE_NAME);
const setupCodeFile = () => authFile(SETUP_CODE_FILE_NAME);

/** Mint the one-time code that lets its holder choose the password, replacing
 *  any earlier one. Only its hash is stored. */
export function createSetupCode(): string {
  const code = randomCode(SETUP_CODE_LENGTH);
  writeSecretFile(
    setupCodeFile(),
    JSON.stringify({ hash: hashCode(code), expiresAt: Date.now() + SETUP_CODE_TTL_MS }),
  );
  return code;
}

function checkSetupCode(code: string): 'ok' | 'wrong' | 'expired' {
  try {
    const record = JSON.parse(fs.readFileSync(setupCodeFile(), 'utf-8')) as {
      hash?: string;
      expiresAt?: number;
    };
    if (!record.hash || !(Number(record.expiresAt) > Date.now())) return 'expired';
    return timingSafeStringEqual(hashCode(code), record.hash) ? 'ok' : 'wrong';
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
  forgetSessions();
  forgetTotp();
  forgetPasskeys();
}

export function passwordIsSet(): boolean {
  return readRecord() !== null;
}

export class PasswordGate {
  private readonly listeners = new Set<(live: ReadonlySet<string>) => void>();
  private readonly attempts = new Map<
    string,
    { count: number; resetAt: number; strikes: number }
  >();
  private readonly challenges = new LoginChallenges();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor() {
    // Catches an expiry, and a change made outside this server (--reset-auth, another server).
    this.timer = setInterval(() => this.check(), PASSWORD_POLL_INTERVAL_MS);
    this.timer.unref();
  }

  dispose(): void {
    clearInterval(this.timer);
    this.listeners.clear();
  }

  /** Changes whenever the password does ('' = none). */
  version(): string {
    return readRecord()?.secret ?? '';
  }

  /** `listener` gets the ids of the live sessions, every poll and every revoke. */
  onCheck(listener: (live: ReadonlySet<string>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private check(): void {
    if (this.listeners.size === 0) return;
    const live = new Set(this.sessions().map((s) => s.id));
    for (const listener of this.listeners) listener(live);
  }

  sessions(): SessionRecord[] {
    return liveSessions(this.version());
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
    return (await this.refusal(address, current)) ?? this.set(next);
  }

  /** End another session, or with no `id` all but `own`. Ending others asks
   *  for the password again; logging `own` out does not. */
  async revoke(
    address: string,
    own: string,
    password: string,
    id?: string,
  ): Promise<string | null> {
    if (id !== own) {
      const refused = await this.refusal(address, password);
      if (refused) return refused;
    }
    try {
      removeSessions(this.version(), (other) => (id ? other === id : other !== own));
    } catch (err) {
      console.error(`[Pixel Agents] Could not save the sessions: ${String(err)}`);
      return 'Could not end the session (see the server log).';
    }
    this.check();
    return null;
  }

  recoveryCodesLeft(): number | undefined {
    return totpRecoveryLeft();
  }

  /** A secret to enrol, for a client who proves the password. */
  async beginTotp(
    address: string,
    password: string,
  ): Promise<{ bytes: Buffer; text: string } | { error: string }> {
    const error = await this.refusal(address, password);
    return error ? { error } : newTotpSecret();
  }

  /** The recovery codes to show once, or why TOTP stayed off. */
  enableTotp(secret: Buffer, code: string): string[] | { error: string } {
    try {
      return enableTotp(secret, code) ?? { error: 'Wrong code.' };
    } catch (err) {
      console.error(`[Pixel Agents] Could not save the TOTP record: ${String(err)}`);
      return { error: 'Could not turn it on (see the server log).' };
    }
  }

  async disableTotp(address: string, password: string): Promise<string | null> {
    const refused = await this.refusal(address, password);
    if (refused) return refused;
    try {
      forgetTotp();
    } catch (err) {
      console.error(`[Pixel Agents] Could not remove the TOTP record: ${String(err)}`);
      return 'Could not turn it off (see the server log).';
    }
    return null;
  }

  passkeys(): Passkey[] {
    return passkeys();
  }

  /** Why this client may not start adding a passkey, or null. */
  async proves(address: string, password: string): Promise<string | null> {
    return this.refusal(address, password);
  }

  async removePasskey(address: string, password: string, id: string): Promise<string | null> {
    const refused = await this.refusal(address, password);
    if (refused) return refused;
    try {
      removePasskey(id);
    } catch (err) {
      console.error(`[Pixel Agents] Could not save the passkeys: ${String(err)}`);
      return 'Could not remove the passkey (see the server log).';
    }
    return null;
  }

  passkeyOptions(rp: RelyingParty) {
    return this.challenges.options(rp);
  }

  /** A full login: the passkey verified its user, so neither password nor TOTP. */
  async passkeyLogin(
    address: string,
    rp: RelyingParty,
    response: unknown,
    userAgent = '',
  ): Promise<{ session: string } | 'wrong' | 'limited'> {
    if (!this.countAttempt(address)) return 'limited';
    // A reset or a new password while we verify makes this login stale.
    const version = this.version();
    if (!version || !(await this.challenges.verify(rp, response)) || this.version() !== version) {
      logLogin(address, userAgent, false, 'passkey refused');
      return 'wrong';
    }
    this.attempts.delete(address);
    logLogin(address, userAgent, true, 'logged in with a passkey');
    return { session: createSession(version, address, userAgent) };
  }

  private async refusal(address: string, password: string): Promise<string | null> {
    const proof = await this.verify(address, password);
    if (typeof proof === 'object') {
      this.attempts.delete(address);
      return null;
    }
    return proof === 'limited' ? 'Too many attempts. Wait a minute.' : 'Wrong current password.';
  }

  /** First setup: the code from the host's terminal buys the right to choose
   *  the password, once. */
  async setup(
    address: string,
    code: string,
    password: string,
    userAgent = '',
  ): Promise<{ session: string } | 'wrong' | 'expired' | 'limited' | 'invalid' | 'exists'> {
    if (passwordIsSet()) return 'exists';
    if (passwordLengthError(password)) return 'invalid';
    if (!this.countAttempt(address)) return 'limited';
    const verdict = checkSetupCode(code);
    if (verdict !== 'ok') {
      logLogin(address, userAgent, false, `${verdict} setup code`);
      return verdict;
    }
    // Spent before the slow hash, so a second request can't use it too.
    fs.rmSync(setupCodeFile(), { force: true });
    // A second factor or passkey left behind by a hand-deleted password is not this one's.
    forgetTotp();
    forgetPasskeys();
    if (await this.set(password)) return 'expired';
    const record = readRecord();
    if (!record) return 'expired';
    logLogin(address, userAgent, true, 'first setup');
    return { session: createSession(record.secret, address, userAgent) };
  }

  /** False while `address` must wait. Each full window of attempts doubles the wait.
   *  shortcut: counted per address, so someone with many addresses gets that many
   *  times the guesses; group IPv6 by /64 or add a global cap if that shows up. */
  private countAttempt(address: string): boolean {
    const now = Date.now();
    for (const [key, entry] of this.attempts) {
      if (entry.resetAt + LOGIN_FORGET_MS <= now) this.attempts.delete(key);
    }
    const entry = this.attempts.get(address) ?? { count: 0, resetAt: 0, strikes: 0 };
    if (entry.resetAt <= now) {
      entry.count = 0;
      entry.resetAt = now + LOGIN_WINDOW_MS;
    }
    if (entry.count >= LOGIN_MAX_ATTEMPTS) return false;
    entry.count++;
    if (entry.count === LOGIN_MAX_ATTEMPTS) {
      entry.resetAt = now + Math.min(LOGIN_WINDOW_MS * 2 ** entry.strikes, LOGIN_MAX_LOCK_MS);
      entry.strikes++;
    }
    this.attempts.set(address, entry);
    if (this.attempts.size > LOGIN_MAX_TRACKED_ADDRESSES) {
      this.attempts.delete(this.attempts.keys().next().value!);
    }
    return true;
  }

  /** One password attempt from `address`: the version it proved, or why not.
   *  Attempts are counted BEFORE the slow hash, so parallel guesses can't slip by. */
  private async verify(
    address: string,
    password: string,
  ): Promise<{ version: string } | 'wrong' | 'limited'> {
    if (!this.countAttempt(address)) return 'limited';

    const record = readRecord();
    if (!record?.hash || password.length > PASSWORD_MAX_LENGTH) return 'wrong';
    const hash = await scrypt(password, Buffer.from(record.salt, 'base64'), HASH_BYTES);
    if (!timingSafeStringEqual(hash.toString('base64'), record.hash)) return 'wrong';
    return { version: record.secret };
  }

  /** A login: the Set-Cookie value's session, or why not. The attempts of an
   *  address are forgotten only once every factor passed. */
  async login(
    address: string,
    password: string,
    userAgent = '',
    code = '',
  ): Promise<{ session: string } | 'wrong' | 'limited' | 'code required' | 'wrong code'> {
    const proof = await this.verify(address, password);
    if (typeof proof !== 'object') {
      if (proof === 'wrong') logLogin(address, userAgent, false, 'wrong password');
      return proof;
    }
    if (totpRecoveryLeft() !== undefined && !code) {
      logLogin(address, userAgent, false, 'right password, code asked');
      return LOGIN_CODE_REQUIRED;
    }
    if (!spendTotpCode(code)) {
      logLogin(address, userAgent, false, 'wrong code');
      return LOGIN_WRONG_CODE;
    }
    this.attempts.delete(address);
    logLogin(address, userAgent, true, 'logged in');
    return { session: createSession(proof.version, address, userAgent) };
  }

  /** The id of the live session a request's Cookie header carries, or null. */
  session(cookieHeader: string | undefined): string | null {
    const prefix = `${SESSION_COOKIE_NAME}=`;
    for (const part of (cookieHeader ?? '').split(';')) {
      const cookie = part.trim();
      if (!cookie.startsWith(prefix)) continue;
      const id = sessionId(cookie.slice(prefix.length));
      if (this.touch(id)) return id;
    }
    return null;
  }

  /** Whether the session is still live, noting that it was just used. */
  touch(id: string): boolean {
    const record = readRecord();
    return !!record?.hash && touchSession(record.secret, id);
  }
}
