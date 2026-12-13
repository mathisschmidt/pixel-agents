/**
 * The server's token, Host and origin predicates -- ONE implementation for
 * every gate: the Bearer header (hooks, task board, embedded `/ws`), the
 * standalone sockets' same-origin and Host checks, and the local-only rule of
 * the machine-to-machine routes.
 *
 * Pure functions over plain values so the security-relevant decisions are
 * unit-testable without a live socket, and so a second socket can never grow a
 * second, subtly different copy.
 */

import * as crypto from 'crypto';

import { LOOPBACK_HOSTNAMES, WILDCARD_HOSTNAMES } from './constants.js';

/** Constant-time string compare, length-guarded (timingSafeEqual throws on a
 *  length mismatch; the length itself is not secret). */
export function timingSafeStringEqual(actual: string, expected: string): boolean {
  const actualBuf = Buffer.from(actual);
  const expectedBuf = Buffer.from(expected);
  return actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
}

/** `Authorization: Bearer <token>` check for HTTP routes and the embedded `/ws`. */
export function bearerTokenValid(authorization: string | undefined, expected: string): boolean {
  return timingSafeStringEqual(authorization ?? '', `Bearer ${expected}`);
}

/**
 * Standalone CONNECTION gate: is this handshake same-origin?
 *
 * WebSocket connects are NOT subject to CORS, so without this any web page the
 * user happens to visit could open a socket to 127.0.0.1 and start talking.
 * Comparing Origin's host against the request's own Host header makes the check
 * same-origin by construction — it tracks whatever --host/--port the server was
 * bound to with zero configuration, and treats `localhost` and `127.0.0.1`
 * correctly (a browser derives both headers from the URL that loaded the SPA).
 *
 * A missing Origin passes: non-browser clients send none.
 *
 * This is NOT an access check. Both header values are attacker-supplied, so a
 * DNS-rebound page (`evil.com` → 127.0.0.1) passes equality; access is the
 * session cookie, with the Host allowlist (hostAllowed) on top.
 */
export function isAllowedWebSocketOrigin(
  origin: string | undefined,
  host: string | undefined,
): boolean {
  if (origin === undefined || origin === '') return true;
  try {
    return new URL(origin).host === host;
  } catch {
    // An unparseable Origin is not a same-origin browser request.
    return false;
  }
}

// ── Host allowlist ─────────────────────────────────────────────

const HOST_CHARS = /^[A-Za-z0-9.\-:[\]]+$/;

/**
 * Lower-cased hostname of a Host header or a bare host argument, with the port
 * and IPv6 brackets stripped (`[::1]:3100` -> `::1`, `Example.ts.net` ->
 * `example.ts.net`), or null when it is empty or unparseable. One normaliser
 * for both sides of the allowlist comparison, so they can't drift.
 */
export function normalizeHostname(host: string | undefined): string | null {
  // Host-shaped characters only: URL parsing would otherwise read
  // `evil@127.0.0.1` or `127.0.0.1/x` as the hostname 127.0.0.1.
  if (!host || !HOST_CHARS.test(host)) return null;
  // A bare IPv6 literal (`::1`, a --host or --allowed-host value) has no
  // brackets; URL parsing needs them.
  const bracketed = !host.startsWith('[') && host.split(':').length > 2 ? `[${host}]` : host;
  try {
    const { hostname } = new URL(`http://${bracketed}`);
    const bare =
      hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
    return bare === '' ? null : bare;
  } catch {
    return null;
  }
}

/** True when a bind host or Host header names this machine's loopback. */
export function isLoopbackHost(host: string | undefined): boolean {
  const name = normalizeHostname(host);
  return name !== null && (LOOPBACK_HOSTNAMES as readonly string[]).includes(name);
}

/**
 * The Host names a standalone browser may arrive under: loopback,
 * the bind address when it is a specific one, and every `--allowed-host`.
 *
 * Why a Host allowlist on top of the session: DNS rebinding. A rebound page
 * reaches this server while its Host header is still the attacker's domain --
 * never a name the operator listed. Defence in depth, applied to setup, login
 * and both sockets.
 *
 * Why explicit, rather than "loopback only when bound to loopback": a reverse
 * proxy (Tailscale Serve, cloudflared) forwards to 127.0.0.1 with its public
 * name as Host.
 */
export function privilegedHostnames(
  bindHost: string,
  allowedHosts: readonly string[],
): ReadonlySet<string> {
  const names = new Set<string>(LOOPBACK_HOSTNAMES);
  for (const host of [bindHost, ...allowedHosts]) {
    const name = normalizeHostname(host);
    if (name !== null && !(WILDCARD_HOSTNAMES as readonly string[]).includes(name)) {
      names.add(name);
    }
  }
  return names;
}

export function hostAllowed(host: string | undefined, allowed: ReadonlySet<string>): boolean {
  const name = normalizeHostname(host);
  return name !== null && allowed.has(name);
}

/** Headers a reverse proxy adds: the caller is somebody else. */
const PROXY_HEADERS = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip', 'via'];

/** True for a request a process on this machine sent straight to this server:
 *  a loopback peer, a loopback Host, and no sign of a proxy. */
export function isDirectLocalRequest(
  peer: string | undefined,
  headers: Record<string, unknown>,
): boolean {
  return (
    isLoopbackHost(peer?.replace(/^::ffff:/, '')) &&
    isLoopbackHost(headers['host'] as string | undefined) &&
    PROXY_HEADERS.every((name) => headers[name] === undefined)
  );
}

/** Plain HTTP that never crossed a network: sent straight here from this machine
 *  (loopback, or our own address), with no proxy in between. */
export function isSameMachineRequest(
  peer: string | undefined,
  local: string | undefined,
  headers: Record<string, unknown>,
): boolean {
  return (
    isDirectLocalRequest(peer, headers) ||
    (peer !== undefined &&
      peer === local &&
      PROXY_HEADERS.every((name) => headers[name] === undefined))
  );
}
