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

Fastify v5 with `@fastify/cors`, `@fastify/websocket`, and (in standalone) `@fastify/static`:

| Method | Path                      | Purpose                                                |
| ------ | ------------------------- | ------------------------------------------------------ |
| POST   | `/api/hooks/:providerId`  | Bearer-authenticated hook event ingress                |
| POST   | `/api/usage/:providerId`  | Bearer-authenticated usage report (status line bridge) |
| GET    | `/api/tasks`              | Bearer-authenticated: the task board's tasks + roles   |
| POST   | `/api/tasks`              | Bearer-authenticated: add a task (the task command)    |
| POST   | `/api/login` (standalone) | Password → session cookie (same-origin, rate-limited)  |
| GET    | `/api/health`             | Liveness: `{ ok, version, port, pid }`                 |
| GET    | `/ws`                     | Bidirectional protocol channel                         |
| GET    | `/*` (standalone only)    | Webview SPA via `@fastify/static`                      |

`/ws` is gated in **two tiers**, because messages over this socket launch shells, grant durable machine-wide hook consent, and rewrite persisted state.

1. **Connection** (`isAllowedWebSocketOrigin`): embedded requires the Bearer token; standalone requires a same-origin handshake. A missing Origin still connects (non-browser clients send none). This tier is weak by design — a DNS-rebound page sends `Origin` and `Host` as the same attacker-chosen name and IS accepted (`httpServerWs.test.ts` pins that).
2. **Privileged messages** (`standaloneTokenValid`, `ClientMessageContext.privileged`): proved by an out-of-band secret — embedded via its Bearer token, standalone via the server token in the `/ws` `?token=` query, which the CLI prints in the local URL and the SPA forwards (`webview-ui/src/transport/index.ts`). **Never a network position**: peer address, `Host` and `Origin` all ride the channel a proxy speaks, so a LAN-bound forwarder piping bytes to 127.0.0.1 satisfies all three. The token is a replayable bearer capability, not evidence of locality — it reaches browser history (Fastify's request log redacts it, `wsAuth.redactTokenQuery`), so the printed URL is documented to the user as a secret. Standalone persists it in `~/.pixel-agents/standalone-token` (0600) so a bookmarked URL survives restarts; `--rotate-token` replaces it (revoking every device at once; refused while another standalone server is running, since it would keep honouring the old one). The terminal socket (`/terminal/:agentId`) carries it the same way and both sockets decide privilege with ONE predicate, `wsAuth.standaloneHandshakeVerdict`: the token AND an allowed `Host` — loopback, a specific `--host`, or a name passed with `--allowed-host` (anti-DNS-rebinding defence in depth). The allowlist is explicit rather than "loopback when loopback-bound" because a reverse proxy (Tailscale Serve) forwards to 127.0.0.1 under its public name; a loopback-only rule forced `--host 0.0.0.0`, exposing the port and the token in transit to the LAN. **An unprivileged client is read-only**: it may load and watch the office (`webviewReady`) and NOTHING else — every other message is refused by one gate at the top of `handleClientMessage` (`refuseReadOnly`), so a new message type is privileged by default. Where the UI updates optimistically (settings toggles, hooks toggle, asset directories, area mappings), the refused client is re-sent the real state. A tokened connection under an unlisted Host is read-only too and logs the `--allowed-host` hint. A second standalone launch reuses a running server only when its access matches (`ServerConfig.standalone`: terminal on/off, bind host, allowed hosts) — otherwise `--no-terminal` would silently attach to a server with a shell.

### Password protection (standalone, optional)

`server/src/passwordGate.ts`. Off by default. With a password set there are three kinds of client: the **token holder** (unchanged, the only one who may `setPassword`), a **password session** (privileged like a token holder, under any Host), and everyone else, who is closed with `WS_CLOSE_LOCKED` on `/ws` and `/terminal/:agentId` before anything is sent; the SPA then renders only the password screen. The static SPA and `/api/health` stay open; hooks, usage and task routes keep their Bearer token.

- Set, change, remove: Settings, in a session opened with the tokened URL (8 to 256 characters). No restart.
- Forgotten password: on the host, `pixel-agents --remove-password` (or delete `~/.pixel-agents/password`); a running server notices within a second. There is no network reset.
- Stored as a salted scrypt hash, mode 0600; an unreadable or damaged file locks everyone but the token holder.
- Sessions are stateless cookies (`HttpOnly`, `SameSite=Strict`, 30 days) signed with a secret minted at each set: they survive restarts and end when the password changes or is removed, and connected clients are cut.
- Login allows 5 attempts per minute per peer address. Behind a reverse proxy every visitor shares one address, so a guesser can delay others' logins (the tokened URL is unaffected).
- **Plain HTTP on a LAN sends the password and the session cookie unencrypted.** Put TLS in front (e.g. Tailscale Serve).

The **hooks preference is persisted only after the install/uninstall settled and the on-disk result agrees** — writing it first strands the user when an uninstall fails: entries still firing, but a persisted hooks-off makes the next startup skip the consent/install path entirely.

Server discovery written to `~/.pixel-agents/server.json` with `{ port, pid, authToken }`. Multi-window safe: a second server detects an existing `server.json` and reuses or replaces it based on PID liveness.

### ClientMessageHandler

Single dispatch point for `ClientMessage`. Each variant calls into `AgentRuntime`, `AgentStateStore`, `LayoutPersistence`, or `FileStateAdapter`, or delegates to host-specific callbacks (`onLaunchAgent`, `onOpenSessionsFolder`, `onExportLayout`, `onImportLayout`, `onSetHooksEnabled`). Both surfaces wire the same handler.

### ServerAgentState (server/src/types.ts)

Per-agent runtime data: provider reference, session key, transcript-fallback fields (`jsonlFile`, `fileOffset`, `lineBuffer`), tool state Maps and Sets, team fields (`teamName`, `agentName`, `isTeamLead`, `leadAgentId`, `teamUsesTmux`), context usage (`contextTokens`, `maxContextTokens`, `sawMainChainUsage`), and the **`hookDelivered`** flag that suppresses heuristic timers when hooks are flowing.

## Persistence

```
~/.pixel-agents/
  (all of these but hooks/, server.json, servers/, standalone-token, password and pty-host/ follow the data folder: `--data-dir` / PIXEL_AGENTS_DATA_DIR, server/src/dataDir.ts)
  config.json              { vscode, standalone, externalAssetDirectories, hooksConsent, hooksEnabled (both per-provider), directories (name, path, characterOrder: never characters), recentCharacters, charactersMadeGlobal }
  vscode-state.json        { agents, seats, cardOrder }
  standalone-state.json    { agents, seats, cardOrder }
  layout.json              OfficeLayout (shared across surfaces)
  characters.json          CharacterProfile[] (shared across surfaces; absent = the six defaults)
  wardrobe-items.json      WardrobeItem[]: custom items saved from the pixel editor (absent = none)
  server.json              { port, pid, authToken }
  password                 { salt, hash, secret } — only while password protection is on (0600; beside standalone-token, not in the data folder)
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
