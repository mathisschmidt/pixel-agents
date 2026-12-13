import * as os from 'os';
import * as path from 'path';

import {
  MAX_PORT,
  MIN_PORT,
  PIXEL_AGENTS_DIR,
  SERVER_REGISTRY_PROTOCOL_VERSION,
} from './constants.js';

/** Minimum fields the hook producer needs to contact a server. Kept separate
 *  from ServerConfig so the new hook script can still reach an old server via
 *  the legacy server.json record during the mixed-version compatibility window. */
export interface ServerTarget {
  port: number;
  pid: number;
  token: string;
  debugLog?: string;
}

/**
 * What a standalone server exposes, as the operator asked for it at launch.
 * Recorded so a second `npx pixel-agents` reuses a running server only when it
 * would have started the SAME one -- otherwise `--no-terminal` or a narrower
 * `--host` would be silently ignored in favour of a server that has a shell.
 */
export interface StandaloneAccess {
  /** Whether the browser may launch agents and attach to their terminals. */
  terminal: boolean;
  /** Bind address. */
  host: string;
  /** Normalized, sorted `--allowed-host` names. */
  allowedHosts: string[];
  /** The data folder it serves (absent in records from before it could change: the
   *  default one). */
  dataDir?: string;
  /** The CLI the office runs (absent in records from before there were two: Claude). */
  provider?: string;
  /** Whether it serves HTTPS (absent = plain HTTP). */
  tls?: boolean;
}

/** Complete per-server discovery record stored in the multi-server registry. */
export interface ServerConfig extends ServerTarget {
  /** Timestamp (ms) when the server started. */
  startedAt: number;
  /** Whether this server serves the webview SPA (standalone / !embedded). */
  servesSpa: boolean;
  /** The browser's port, when `port` is the scripts' own listener (TLS). */
  webPort?: number;
  /** Registry record format version. */
  protocol: number;
  /** Standalone servers only. Absent on an entry written before this field
   *  existed, which then never matches a standalone request (start fresh). */
  standalone?: StandaloneAccess;
}

/** Whether a running server's access matches what this launch asked for.
 *  Embedded servers carry none and match each other. */
/** The data folder a record without one served. */
const defaultDataDir = (): string => path.join(os.homedir(), PIXEL_AGENTS_DIR);

export function sameStandaloneAccess(
  running: StandaloneAccess | undefined,
  wanted: StandaloneAccess | undefined,
): boolean {
  if (running === undefined || wanted === undefined) return running === wanted;
  return (
    running.terminal === wanted.terminal &&
    (running.provider ?? 'claude') === (wanted.provider ?? 'claude') &&
    running.host === wanted.host &&
    (running.tls ?? false) === (wanted.tls ?? false) &&
    running.allowedHosts.length === wanted.allowedHosts.length &&
    running.allowedHosts.every((h, i) => h === wanted.allowedHosts[i]) &&
    // Another office's data is another office: never reuse a server across data folders.
    (running.dataDir ?? defaultDataDir()) === (wanted.dataDir ?? defaultDataDir())
  );
}

function isStandaloneAccess(value: unknown): value is StandaloneAccess {
  return (
    isRecord(value) &&
    typeof value.terminal === 'boolean' &&
    typeof value.host === 'string' &&
    Array.isArray(value.allowedHosts) &&
    value.allowedHosts.every((h) => typeof h === 'string') &&
    (value.dataDir === undefined || typeof value.dataDir === 'string') &&
    (value.provider === undefined || typeof value.provider === 'string') &&
    (value.tls === undefined || typeof value.tls === 'boolean')
  );
}

/** A JSON object: not null, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validate the contact fields shared by current and legacy discovery records. */
export function isServerTarget(value: unknown): value is ServerTarget {
  if (!isRecord(value)) return false;
  return (
    Number.isSafeInteger(value.port) &&
    (value.port as number) >= MIN_PORT &&
    (value.port as number) <= MAX_PORT &&
    Number.isSafeInteger(value.pid) &&
    (value.pid as number) > 0 &&
    typeof value.token === 'string' &&
    value.token.length > 0 &&
    (value.debugLog === undefined || typeof value.debugLog === 'string')
  );
}

/** Validate a complete current-version registry record before reuse/fan-out. */
export function isServerConfig(value: unknown): value is ServerConfig {
  if (!isServerTarget(value) || !isRecord(value)) return false;
  return (
    Number.isSafeInteger(value.startedAt) &&
    (value.startedAt as number) >= 0 &&
    typeof value.servesSpa === 'boolean' &&
    (value.webPort === undefined || Number.isSafeInteger(value.webPort)) &&
    value.protocol === SERVER_REGISTRY_PROTOCOL_VERSION &&
    (value.standalone === undefined || isStandaloneAccess(value.standalone))
  );
}
