/**
 * Who tried to log in to the standalone office, in ~/.pixel-agents/login-log (0600):
 * what the Security dialog shows. Rate-limited attempts aren't written.
 */

import * as fs from 'fs';

import {
  LOGIN_ADDRESS_MAX_LENGTH,
  LOGIN_LOG_FILE_NAME,
  LOGIN_LOG_MAX_PER_KIND,
  LOGIN_LOG_SHOWN,
} from './constants.js';
import { authFile, deviceName, writeSecretFile } from './sessionStore.js';

export interface LoginRecord {
  at: number;
  ip: string;
  device: string;
  ok: boolean;
  what: string;
}

function read(): LoginRecord[] {
  try {
    const records = JSON.parse(fs.readFileSync(authFile(LOGIN_LOG_FILE_NAME), 'utf-8'));
    return Array.isArray(records) ? (records as LoginRecord[]) : [];
  } catch {
    return [];
  }
}

export function logLogin(ip: string, userAgent: string, ok: boolean, what: string): void {
  const record = {
    at: Date.now(),
    ip: ip.slice(0, LOGIN_ADDRESS_MAX_LENGTH),
    device: deviceName(userAgent),
    ok,
    what,
  };
  const records = [...read(), record];
  const newest = (kind: boolean) =>
    records.filter((r) => r.ok === kind).slice(-LOGIN_LOG_MAX_PER_KIND);
  try {
    writeSecretFile(
      authFile(LOGIN_LOG_FILE_NAME),
      JSON.stringify([...newest(true), ...newest(false)].sort((a, b) => a.at - b.at)),
    );
  } catch (err) {
    // A full disk must not lock the owner out.
    console.error(`[Pixel Agents] Could not save the login log: ${String(err)}`);
  }
}

/** Newest first. */
export function recentLogins(): LoginRecord[] {
  return read().reverse().slice(0, LOGIN_LOG_SHOWN);
}
