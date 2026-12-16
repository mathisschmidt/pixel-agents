# Server runtime and persistence

Moved out of CLAUDE.md verbatim; read it when working in this area.

## Server Runtime

`AgentRuntime` (`server/src/agentRuntime.ts`) is the shared lifecycle core. Both surfaces (`adapters/vscode/PixelAgentsViewProvider.ts` and `server/src/cli.ts`) compose the same runtime; only the `StateAdapter` namespace, `MessageTransport`, and `TerminalAdapter` differ.

```typescript
export class AgentRuntime {
  constructor(opts: {
    store: AgentStateStore;
    providerRegistry: ProviderRegistry;
    layoutPersistence: LayoutPersistence;
    assetCache: AssetCache;
    config: Pick<AdapterSettings, 'hooksEnabled' | 'watchAllSessions'>;
    terminalAdapter?: TerminalAdapter;
    callbacks: RuntimeLifecycleCallbacks;
  });
  registerAgent / unregisterAgent / removeAgent / removeTeammate / removeTeammates
  restoreExternalAgents / handleHookEvent
  startProjectScan / startExternalScanning / startStaleCheck
  dispose();
}
```

Owns timer Maps (waiting, permission, text-idle, stale), scanners (project-dir 1 s, external 3 s, stale 30 s), `HookEventHandler`, `SessionRouter`, `DismissalTracker`. Scanners are skipped entirely while hooks are flowing (`hookDelivered` is set on every agent). `RuntimeLifecycleCallbacks` is the only seam between runtime and host.

### AgentStateStore

EventEmitter-backed container in `server/src/agentStateStore.ts`. Typed mutations, typed events (`agentAdded`, `agentRemoved`, `agentUpdated`, `broadcast`). The broadcast layer subscribes once at boot and translates `StoreEvents` into `ServerMessage` over the active transport. **No module under `server/` calls a transport method directly.**

### SessionRouter and DismissalTracker

Two extracted classes that replaced ad-hoc module state. `SessionRouter` owns `session_id → agent_id` mapping, pre-registration event buffering, and pending external sessions. `DismissalTracker` unifies four legacy globals (`dismissedJsonlFiles`, `clearDismissedFiles`, `seededMtimes`, `pendingClearFiles`) into one class with typed reasons.

### HTTP + WebSocket Server

Fastify v5 with `@fastify/websocket` and (in standalone) `@fastify/static`:

| Method | Path                                                      | Purpose                                                |
| ------ | --------------------------------------------------------- | ------------------------------------------------------ |
| POST   | `/api/hooks/:providerId`                                  | Bearer-authenticated hook event ingress                |
| POST   | `/api/usage/:providerId`                                  | Bearer-authenticated usage report (status line bridge) |
| GET    | `/api/tasks`                                              | Bearer-authenticated: the task board's tasks + roles   |
| POST   | `/api/tasks`                                              | Bearer-authenticated: add a task (the task command)    |
| POST   | `/api/login` (standalone)                                 | Password → session cookie (same-origin, rate-limited)  |
| POST   | `/api/setup` (standalone)                                 | Setup code + first password → session cookie           |
| POST   | `/api/passkey/options`, `/api/passkey/login` (standalone) | Passkey challenge → session cookie                     |
| GET    | `/api/health`                                             | Liveness: `{ ok, version, port, pid }`                 |
| GET    | `/ws`                                                     | Bidirectional protocol channel                         |
| GET    | `/*` (standalone only)                                    | Webview SPA via `@fastify/static`                      |

Messages over `/ws` launch shells and rewrite persisted state, so a standalone client is either logged in or gets nothing. There is no read-only tier and no token in any URL.

- **Sockets** (`/ws`, `/terminal/:agentId`): same-origin Origin (a missing one passes), an allowed `Host` (loopback, a specific `--host`, or `--allowed-host`: defence against DNS rebinding) and a session cookie. Otherwise `/ws` is closed with `WS_CLOSE_LOCKED` (log in) or `WS_CLOSE_SETUP` (no password yet) before anything is sent, and the SPA renders only that screen. Embedded (VS Code) requires the Bearer token instead.
- **Machine-to-machine routes** (hooks, usage, tasks): the Bearer token from `server.json`, and in standalone only from a process on this machine (`wsAuth.isDirectLocalRequest`: loopback peer and Host, no proxy headers). The token opens no socket.
- The static SPA and `/api/health` stay open.
- **HTTPS** (`--tls-cert` / `--tls-key`): the web port speaks TLS, and a second plain listener on an ephemeral `127.0.0.1` port serves only health and the machine-to-machine routes, so hook and task scripts need no TLS. `server.json` then holds that port, with `webPort` for the browser's.
- **Dictation** (`server/src/dictation.ts`): `GET/POST /api/dictation`, session-gated. The browser's mic button posts a 16 kHz mono WAV; the server relays it to the OpenAI-compatible speech-to-text service named by `PIXEL_AGENTS_STT_URL` (+ `_MODEL`, `_LANGUAGE`, `_API_KEY`) and returns `{ text }`, which the UI types into the shown terminal without Enter. Unset = the button is hidden. The server runs no model.
- **Setup, login and passkey** routes answer 426 to plain HTTP unless it never crossed a network (`wsAuth.isSameMachineRequest`); a proxy on loopback is believed about `X-Forwarded-Proto` and `-For` (Fastify `trustProxy: 'loopback'`), which also makes the session cookie `Secure`.
- **Hardening** (standalone): CSP, anti-framing, nosniff, `Referrer-Policy` on every response (`SECURITY_HEADERS`; a new outside resource in the webview needs a CSP entry), HSTS over HTTPS, non-GET requests from another Origin refused, no CORS, 64 KB bodies, 16 MB socket messages, 30 s to send a request.
- Each start sets `~/.pixel-agents` to 0700 (`securePrivateDirs`). Under `--no-terminal` MCP servers can't be saved (their command would run). What is open: `docs/security-audit.md`.
- A second standalone launch reuses a running server only when its access matches (`ServerConfig.standalone`: terminal on/off, bind host, allowed hosts).

### Password (standalone, mandatory)

`server/src/passwordGate.ts`.

- First setup: the CLI prints a one-time setup code (`SETUP_CODE_TTL_MS`, single use, stored hashed in `~/.pixel-agents/setup-code`) that `POST /api/setup` trades for the first password.
- Change: Settings, with the current password (8 to 256 characters). Every session ends, the changer's included.
- Recovery: `pixel-agents --reset-auth` on the host forgets the password and prints a new code; a running server notices within a second. There is no network reset.
- Stored as a salted scrypt hash, mode 0600; an unreadable or damaged file locks everyone out until a reset.
- Sessions are server side (`sessionStore.ts`, `~/.pixel-agents/sessions`, 0600): the `HttpOnly`, `SameSite=Strict` cookie is a random token, only its SHA-256 is stored, with device (User-Agent), IP (behind a loopback proxy, the last `X-Forwarded-For` entry), created and last seen. They end 30 days after login or after 7 days unused, survive restarts, and all end when the password changes.
- Settings → Security lists them; revoking one or all others asks for the password again (logging yourself out doesn't). A revoked or expired session's sockets close within a second (`PasswordGate.onCheck`).
- TOTP (`totp.ts`, `~/.pixel-agents/totp`, 0600, optional): RFC 6238, one step either side, a step never accepted twice; 10 hashed one-time recovery codes. A login with the right password answers 401 `code required` until `code` is sent; the address's attempts are forgotten only after both factors. Enrolling and turning off ask for the password; a password change keeps it, `--reset-auth` drops it. A damaged record stays on and matches nothing.
- Passkeys (`passkeys.ts`, `~/.pixel-agents/passkeys`, 0600, optional): WebAuthn with user verification and a discoverable credential, a full login by itself (no password, no TOTP). `POST /api/passkey/options` gives a single-use challenge (5 minutes, names no credential), `POST /api/passkey/login` trades the signed one for a session. The RP ID is the request's `Host`, which must be an allowed one; browsers allow none on an IP address, so plain `127.0.0.1` has no passkeys (use `localhost` or HTTPS). Adding and removing ask for the password. A password change keeps them, setup and `--reset-auth` drop them. Removing one doesn't end the sessions it opened (revoke those in the list).
- Login and setup allow 5 attempts per minute per client address, and each window used up doubles the wait (up to an hour; forgotten after a quiet day or a success).
- Attempts are logged in `~/.pixel-agents/login-log` (`loginLog.ts`, 0600, the last 50 successes and 50 failures; rate-limited ones are not written) and shown in Settings → Security.

The **hooks preference is persisted only after the install/uninstall settled and the on-disk result agrees** — writing it first strands the user when an uninstall fails: entries still firing, but a persisted hooks-off makes the next startup skip the consent/install path entirely.

Server discovery written to `~/.pixel-agents/server.json` with `{ port, pid, authToken }`. Multi-window safe: a second server detects an existing `server.json` and reuses or replaces it based on PID liveness.

### ClientMessageHandler

Single dispatch point for `ClientMessage`. Each variant calls into `AgentRuntime`, `AgentStateStore`, `LayoutPersistence`, or `FileStateAdapter`, or delegates to host-specific callbacks (`onLaunchAgent`, `onOpenSessionsFolder`, `onExportLayout`, `onImportLayout`, `onSetHooksEnabled`). Both surfaces wire the same handler.

### ServerAgentState (server/src/types.ts)

Per-agent runtime data: provider reference, session key, transcript-fallback fields (`jsonlFile`, `fileOffset`, `lineBuffer`), tool state Maps and Sets, team fields (`teamName`, `agentName`, `isTeamLead`, `leadAgentId`, `teamUsesTmux`), context usage (`contextTokens`, `maxContextTokens`, `sawMainChainUsage`), and the **`hookDelivered`** flag that suppresses heuristic timers when hooks are flowing.

## Persistence

```
~/.pixel-agents/
  (all of these but hooks/, server.json, servers/, password, totp, passkeys, sessions, login-log, setup-code and pty-host/ follow the data folder: `--data-dir` / PIXEL_AGENTS_DATA_DIR, server/src/dataDir.ts)
  config.json              { vscode, standalone, externalAssetDirectories, hooksConsent, hooksEnabled (both per-provider), directories (name, path, characterOrder: never characters), recentCharacters, charactersMadeGlobal }
  vscode-state.json        { agents, seats, cardOrder }
  standalone-state.json    { agents, seats, cardOrder }
  layout.json              OfficeLayout (shared across surfaces)
  characters.json          CharacterProfile[] (shared across surfaces; absent = the six defaults)
  wardrobe-items.json      WardrobeItem[]: custom items saved from the pixel editor (absent = none)
  server.json              { port, pid, authToken }
  password                 { salt, hash, secret } (0600, not in the data folder)
  totp                     { secret, lastStep, recovery: hashes } — only while TOTP is on (0600, not in the data folder)
  passkeys                 Passkey[]: public keys, only while one is added (0600, not in the data folder)
  sessions                 SessionRecord[]: hashed session ids (0600, not in the data folder)
  login-log                LoginRecord[]: recent login attempts (0600, not in the data folder)
  setup-code               { hash, expiresAt } — a pending first setup (0600, not in the data folder)
  usage-limits.json        { [providerId]: { fiveHour?, sevenDay?, updatedAt } } — last plan-usage report (usage bars)
  tasks.json               Task[] — the task board (shared across surfaces; absent = empty)
  quick-tasks.json         QuickTask[] — the task board's quick tasks (absent = none)
  skills/<id>/SKILL.md     The skill library: one Agent Skill folder per skill (anything beside SKILL.md comes along)
  character-skills.json    { [character id]: skill id[] } — which characters have which skills
  skill-bundles/<character id>/pixel-agents/skills/  A character's skills, gathered afresh at every launch and wake (rebuildable)
  mcp-servers.json         { servers: office MCP servers (name, config, roles, characters), placed: { furniture uid: server name } } — mode 0600 (configs may hold secrets)
  mcp-bundles/<character id>.json  A character's office MCP servers as one --mcp-config file, written afresh at every launch and wake (0600, rebuildable)
  token-usage.json         The monitor's token counts per transcript (byte offset read so far, totals, per day) — a cache the transcripts can rebuild
  hooks/claude-hook.js     Bundled hook script (CJS, shebang)
  hooks/claude-statusline.js  Status line bridge script (only while Usage Bars is on)
```

`FileStateAdapter({ namespace })` backs both runtimes. Per-namespace settings: `soundEnabled`, `lastSeenVersion`, `alwaysShowLabels`, `watchAllSessions`, `hooksInfoShown` (the hooks preference is per-provider and machine-global, at the config top level). Running both surfaces in parallel never clobbers either.

`migrateVsCodeState` (VS Code adapter only) walks each known legacy key once with **verify-before-clear** semantics: write to file, read back, only then clear the legacy key. While anything remains unmigrated, activation shows a non-blocking warning.

Layout and character-profile writes go through ONE `writeJsonAtomic` (tmp + rename) beside ONE generic watcher (`jsonFileWatcher.ts`: hybrid `fs.watch` + 2 s polling) used for both `layout.json` and `characters.json`; the write marks every live watcher of that path, after it succeeded (a failed write throws and marks nothing), so no watcher re-reads our own write and no caller has to remember to say so — except a `/ws` client's `saveLayout`, written with `reportToWatchers` so the VS Code panel's layout watcher still hears of it. An external `characters.json` change that validates updates the cached list and is broadcast as `characterProfilesLoaded` without a `saveId`; one that doesn't validate is ignored.
