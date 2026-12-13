/** One-time codes a person reads and types: the setup code, TOTP recovery codes. */

import * as crypto from 'crypto';

import { TYPED_CODE_ALPHABET } from './constants.js';

/** In dashed groups of four or five, for reading. */
export function randomCode(length: number): string {
  const code = Array.from(
    { length },
    () => TYPED_CODE_ALPHABET[crypto.randomInt(TYPED_CODE_ALPHABET.length)],
  ).join('');
  const group = length % 5 === 0 ? 5 : 4;
  return code.replace(new RegExp(`(.{${group}})(?=.)`, 'g'), '$1-');
}

/** Case, spaces and dashes don't matter when the code is typed. */
export function hashCode(code: string): string {
  return crypto
    .createHash('sha256')
    .update(code.toUpperCase().replace(/[\s-]/g, ''))
    .digest('base64');
}
