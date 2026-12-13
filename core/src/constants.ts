/**
 * Shared constants used across server, extension, and webview.
 * Only constants needed by core interfaces live here.
 * Server-specific timing constants stay in server/src/constants.ts.
 * Webview-specific rendering constants stay in webview-ui/src/constants.ts.
 * Provider-specific constants stay in their provider directory.
 */

// ── Hook API ─────────────────────────────────────────────────

export const HOOK_API_PREFIX = '/api/hooks';
/** Path prefix for a provider's account usage reports (`/api/usage/:providerId`),
 *  sent by the status line bridge. Bearer-authenticated like the hook route. */
export const USAGE_API_PREFIX = '/api/usage';
export const SERVER_JSON_DIR = '.pixel-agents';
export const SERVER_JSON_NAME = 'server.json';
export const HOOK_SCRIPTS_DIR = '.pixel-agents/hooks';

// ── Display ──────────────────────────────────────────────────

export const BASH_COMMAND_DISPLAY_MAX_LENGTH = 30;
export const TASK_DESCRIPTION_DISPLAY_MAX_LENGTH = 40;

// ── Terminal (standalone embedded terminal) ──────────────────
// The raw PTY byte stream deliberately lives OUTSIDE the AsyncAPI contract --
// it is a data plane (unstructured, high-frequency), not a control plane.
// Only the terminal's control-plane facts (availability, session open/close)
// are AsyncAPI ServerMessages. See docs/design/standalone-terminal.md.

/** Path prefix for the per-agent terminal WebSocket: `/terminal/:agentId`. The
 *  handshake carries the session cookie, exactly like `/ws` (see
 *  server/src/httpServer.ts); the frame shapes are in terminalFrames.ts. */
export const TERMINAL_WS_PREFIX = '/terminal';

// ── Password protection (standalone) ─────────────────────────

/** POST `{ password }` here to get a session cookie. */
export const LOGIN_PATH = '/api/login';
/** A passkey login (standalone): ask for a challenge, then send it back signed. */
export const PASSKEY_OPTIONS_PATH = '/api/passkey/options';
export const PASSKEY_LOGIN_PATH = '/api/passkey/login';

/** 401 bodies of a login whose password was right but TOTP is on. */
export const LOGIN_CODE_REQUIRED = 'code required';
export const LOGIN_WRONG_CODE = 'wrong code';
/** Socket close code: a password is set and this client has not given it. */
export const WS_CLOSE_LOCKED = 4005;
/** Choosing the first password with the setup code the CLI printed (standalone). */
export const SETUP_PATH = '/api/setup';
/** No password yet: nothing is served until one is chosen. */
export const WS_CLOSE_SETUP = 4006;

// ── Transport ────────────────────────────────────────────────
// Connection-state names for the MessageTransport state machine.

export const TRANSPORT_STATE_CONNECTING = 'connecting';
export const TRANSPORT_STATE_CONNECTED = 'connected';
export const TRANSPORT_STATE_RECONNECTING = 'reconnecting';
export const TRANSPORT_STATE_DISCONNECTED = 'disconnected';
