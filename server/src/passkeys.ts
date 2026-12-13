/**
 * Passkeys of the standalone login, in ~/.pixel-agents/passkeys (0600).
 *
 * A passkey with user verification is a full login by itself. It only works
 * under the host name it was added from (its RP ID), which must be one the
 * server accepts logins at, and only over HTTPS or on localhost. The file holds
 * public keys, is read afresh every time, and an unreadable one holds no passkey.
 */

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';

import {
  PASSKEY_CHALLENGE_TTL_MS,
  PASSKEY_FILE_NAME,
  PASSKEY_MAX_CHALLENGES,
  PASSKEY_MAX_COUNT,
  PASSKEY_NAME_MAX_LENGTH,
} from './constants.js';
import { authFile, writeSecretFile } from './sessionStore.js';
import { hostAllowed, normalizeHostname } from './wsAuth.js';

type RegistrationResponse = Parameters<typeof verifyRegistrationResponse>[0]['response'];
type AuthenticationResponse = Parameters<typeof verifyAuthenticationResponse>[0]['response'];
type Transports = NonNullable<RegistrationResponse['response']['transports']>;

export interface Passkey {
  /** The credential id (base64url). */
  id: string;
  /** base64 */
  publicKey: string;
  counter: number;
  transports?: Transports;
  name: string;
  rpId: string;
  createdAt: number;
  lastUsedAt?: number;
}

/** Where a ceremony happens: what the browser must have signed for. */
export interface RelyingParty {
  rpId: string;
  origin: string;
}

/** The relying party of a request, or null where a browser allows no passkey:
 *  an unlisted Host, an IP address, or plain HTTP off localhost. */
export function relyingParty(
  origin: string | undefined,
  host: string | undefined,
  allowedHostnames: ReadonlySet<string>,
): RelyingParty | null {
  const rpId = normalizeHostname(host);
  if (!rpId || !hostAllowed(host, allowedHostnames) || net.isIP(rpId)) return null;
  try {
    const url = new URL(origin ?? '');
    const secure = url.protocol === 'https:' || rpId === 'localhost' || rpId.endsWith('.localhost');
    return url.host === host && secure ? { rpId, origin: url.origin } : null;
  } catch {
    return null;
  }
}

export function passkeys(): Passkey[] {
  try {
    const records = JSON.parse(fs.readFileSync(authFile(PASSKEY_FILE_NAME), 'utf-8')) as unknown;
    return Array.isArray(records) ? (records as Passkey[]) : [];
  } catch {
    return [];
  }
}

function save(records: Passkey[]): void {
  writeSecretFile(authFile(PASSKEY_FILE_NAME), JSON.stringify(records));
}

export function forgetPasskeys(): void {
  fs.rmSync(authFile(PASSKEY_FILE_NAME), { force: true });
}

/** Throws when that can't be written. */
export function removePasskey(id: string): void {
  save(passkeys().filter((p) => p.id !== id));
}

export async function registrationOptions(rp: RelyingParty) {
  return generateRegistrationOptions({
    rpName: 'Pixel Agents',
    rpID: rp.rpId,
    userName: `Pixel Agents (${os.hostname()})`,
    // One office, one user: an authenticator keeps a single passkey for it.
    userID: new TextEncoder().encode('owner'),
    excludeCredentials: passkeys()
      .filter((p) => p.rpId === rp.rpId)
      .map(({ id, transports }) => ({ id, transports })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
}

/** Store the passkey the browser made for `challenge`, or say why not. */
export async function addPasskey(
  rp: RelyingParty,
  challenge: string,
  response: unknown,
  name: string,
): Promise<string | null> {
  try {
    const { verified, registrationInfo } = await verifyRegistrationResponse({
      response: response as RegistrationResponse,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpId,
      requireUserVerification: true,
    });
    if (!verified || !registrationInfo) return 'The passkey was refused.';
    const { id, publicKey, counter, transports } = registrationInfo.credential;
    const others = passkeys().filter((p) => p.id !== id);
    if (others.length >= PASSKEY_MAX_COUNT) return 'Too many passkeys: remove one first.';
    save([
      ...others,
      {
        id,
        publicKey: Buffer.from(publicKey).toString('base64'),
        counter,
        transports,
        name: name.trim().slice(0, PASSKEY_NAME_MAX_LENGTH) || 'Passkey',
        rpId: rp.rpId,
        createdAt: Date.now(),
      },
    ]);
    return null;
  } catch (err) {
    console.warn(`[Pixel Agents] Could not add the passkey: ${String(err)}`);
    return 'Could not add the passkey (see the server log).';
  }
}

/** The pending login challenges: each is good once, for a short while. */
export class LoginChallenges {
  private readonly pending = new Map<string, number>();

  async options(rp: RelyingParty) {
    // No allowCredentials: an unauthenticated visitor learns nothing about the passkeys.
    const options = await generateAuthenticationOptions({
      rpID: rp.rpId,
      userVerification: 'required',
      challenge: crypto.randomBytes(32),
    });
    this.pending.set(options.challenge, Date.now() + PASSKEY_CHALLENGE_TTL_MS);
    // Anyone can ask: the oldest go first.
    for (const key of this.pending.keys()) {
      if (this.pending.size <= PASSKEY_MAX_CHALLENGES) break;
      this.pending.delete(key);
    }
    return options;
  }

  private spend(challenge: string): boolean {
    const expiresAt = this.pending.get(challenge) ?? 0;
    this.pending.delete(challenge);
    return expiresAt > Date.now();
  }

  /** True when `response` is a registered passkey signing one of our challenges. */
  async verify(rp: RelyingParty, response: unknown): Promise<boolean> {
    const id = (response as { id?: unknown } | null)?.id;
    const passkey = passkeys().find((p) => p.id === id && p.rpId === rp.rpId);
    if (!passkey) return false;
    try {
      const { verified, authenticationInfo } = await verifyAuthenticationResponse({
        response: response as AuthenticationResponse,
        expectedChallenge: (challenge) => this.spend(challenge),
        expectedOrigin: rp.origin,
        expectedRPID: rp.rpId,
        requireUserVerification: true,
        credential: {
          id: passkey.id,
          publicKey: new Uint8Array(Buffer.from(passkey.publicKey, 'base64')),
          counter: passkey.counter,
          transports: passkey.transports,
        },
      });
      if (!verified) return false;
      // Read again: one removed while we verified stays removed.
      const records = passkeys();
      const current = records.find((p) => p.id === passkey.id);
      if (!current) return false;
      current.counter = authenticationInfo.newCounter;
      current.lastUsedAt = Date.now();
      save(records);
      return true;
    } catch (err) {
      console.warn(`[Pixel Agents] Refused a passkey: ${String(err)}`);
      return false;
    }
  }
}
