/**
 * The optional second factor of the standalone login: TOTP (RFC 6238, SHA-1,
 * 6 digits, 30 s) with one-time recovery codes, in ~/.pixel-agents/totp (0600).
 *
 * The record holds the shared secret, the last time step accepted (a code is
 * never accepted twice) and the hashes of the unused recovery codes. It is read
 * afresh every time; one that can't be read stays ON and matches nothing.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';

import {
  TOTP_DIGITS,
  TOTP_FILE_NAME,
  TOTP_RECOVERY_CODE_COUNT,
  TOTP_RECOVERY_CODE_LENGTH,
  TOTP_SECRET_BYTES,
  TOTP_STEP_MS,
  TOTP_WINDOW_STEPS,
} from './constants.js';
import { authFile, writeSecretFile } from './sessionStore.js';
import { hashCode, randomCode } from './typedCode.js';
import { timingSafeStringEqual } from './wsAuth.js';

interface TotpRecord {
  /** base64 */
  secret: string;
  lastStep: number;
  recovery: string[];
}

const totpFile = () => authFile(TOTP_FILE_NAME);

/** RFC 4648, unpadded: how authenticator apps take a secret. */
export function base32(data: Buffer): string {
  const bits = [...data].map((byte) => byte.toString(2).padStart(8, '0')).join('');
  return (bits.match(/.{1,5}/g) ?? [])
    .map((group) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(group.padEnd(5, '0'), 2)])
    .join('');
}

export function totpCode(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', secret).update(counter).digest();
  const value = mac.readUInt32BE(mac[mac.length - 1] & 0xf) & 0x7fffffff;
  return String(value % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

/** The time step `code` belongs to, within the clock window and after `after`. */
function matchingStep(secret: Buffer, code: string, after: number): number | null {
  const now = Math.floor(Date.now() / TOTP_STEP_MS);
  for (let step = now - TOTP_WINDOW_STEPS; step <= now + TOTP_WINDOW_STEPS; step++) {
    if (step > after && timingSafeStringEqual(code, totpCode(secret, step))) return step;
  }
  return null;
}

function read(): TotpRecord | null {
  try {
    const record = JSON.parse(fs.readFileSync(totpFile(), 'utf-8')) as TotpRecord;
    if (record.secret && Number.isFinite(record.lastStep) && Array.isArray(record.recovery)) {
      return record;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
  }
  return { secret: '', lastStep: Infinity, recovery: [] };
}

/** Recovery codes left, or undefined when TOTP is off. */
export function totpRecoveryLeft(): number | undefined {
  return read()?.recovery.length;
}

/** A secret to show the user. Nothing is stored until a code proves it. */
export function newTotpSecret(): { bytes: Buffer; text: string } {
  const bytes = crypto.randomBytes(TOTP_SECRET_BYTES);
  return { bytes, text: base32(bytes) };
}

/** Turn TOTP on if `code` comes from `secret`: the recovery codes to show once,
 *  or null for a wrong code. Throws when the record can't be written. */
export function enableTotp(secret: Buffer, code: string): string[] | null {
  const step = matchingStep(secret, code.replace(/\s/g, ''), -1);
  if (step === null) return null;
  const codes = Array.from({ length: TOTP_RECOVERY_CODE_COUNT }, () =>
    randomCode(TOTP_RECOVERY_CODE_LENGTH),
  );
  writeSecretFile(
    totpFile(),
    JSON.stringify({
      secret: secret.toString('base64'),
      lastStep: step,
      recovery: codes.map(hashCode),
    } satisfies TotpRecord),
  );
  return codes;
}

export function forgetTotp(): void {
  fs.rmSync(totpFile(), { force: true });
}

/** Spend a login code (from the app, or a recovery code). True when TOTP is off.
 *  Synchronous, so parallel logins can't spend one code twice. */
export function spendTotpCode(code: string): boolean {
  const record = read();
  if (!record) return true;
  const typed = code.replace(/[\s-]/g, '');
  if (typed.length === TOTP_DIGITS) {
    const step = matchingStep(Buffer.from(record.secret, 'base64'), typed, record.lastStep);
    if (step === null) return false;
    record.lastStep = step;
  } else {
    const at = record.recovery.indexOf(hashCode(typed));
    if (at < 0) return false;
    record.recovery.splice(at, 1);
  }
  try {
    writeSecretFile(totpFile(), JSON.stringify(record));
  } catch (err) {
    // Unrecorded, the code could be replayed: refuse it.
    console.error(`[Pixel Agents] Could not save the TOTP record: ${String(err)}`);
    return false;
  }
  return true;
}
