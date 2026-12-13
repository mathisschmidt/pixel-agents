# Security audit (standalone office, branch `security-patch`)

Step 6 of `docs/design/security.md`. A manual review of the code by an AI agent, plus `npm audit`.
It was not a penetration test and no fuzzer or scanner was run.

Threat model: the office is reachable by strangers, and whoever gets in has a shell. So the line
that matters is **before login**; a logged-in user is the owner (except under `--no-terminal`).

## Found and fixed

| Finding                                                                                                                                                                                    | Severity |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| `--no-terminal` still ran commands: a logged-in client could save a local MCP server (or a global one, which every CLI session starts) and the office spawned it. Saving is now refused.   | High     |
| `ws` (used by `@fastify/websocket`): memory exhaustion (GHSA-37g9-w4hg-h9qr). Updated with `npm audit fix`, along with the other non-breaking updates.                                     | High     |
| Data files (task board, settings, saved agents) were written with the default mode. `~/.pixel-agents` is now set to 0700 at each standalone start, and a new `--data-dir` is created 0700. | Medium   |
| The MCP probe read a server's output without limit (memory exhaustion by a broken or hostile MCP server). Capped at 4 MB per unfinished message.                                           | Low      |
| The SSE probe posted the configured headers (often API keys) to whatever origin the server named. Now the configured origin only.                                                          | Low      |
| `mcp-servers.json` could be briefly readable while being written. The temporary file is now 0600 too.                                                                                      | Low      |

## Found, not fixed

| Finding                                                                                                                                                                                        | Severity | Why                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------- |
| Agents run as the office's user. One that is prompt-injected can read `server.json` and add tasks (which other agents then run), and can read or rewrite the password, session and TOTP files. | High     | Inherent without running agents as another user or in a sandbox. An owner decision. |
| Under `--no-terminal`, a logged-in client can still edit the shared task board and skills, which a VS Code office on the same data folder hands to its agents.                                 | Medium   | Sharing them is the feature. Use another `--data-dir` for a watch-only office.      |
| A custom `--data-dir` that already exists keeps its permissions (`mcp-servers.json` and MCP bundles are still 0600).                                                                           | Low      | It may be shared on purpose.                                                        |
| No cap on connections. Each may buffer up to 16 MB before its socket finishes closing, logged in or not.                                                                                       | Low      | Put a public office behind a proxy with connection limits.                          |
| `/api/passkey/options` is not rate limited: flooding it can push out a pending challenge and make a passkey login fail.                                                                        | Low      | Password login is unaffected.                                                       |
| The login rate limit is per address.                                                                                                                                                           | Low      | Marked `shortcut:` in `passwordGate.ts`.                                            |
| A forwarder on the same machine that adds no proxy header (`socat`, a raw TCP tunnel) makes remote clients look local, so password login over plain HTTP is accepted.                          | Low      | Indistinguishable from a local browser. Use TLS.                                    |
| The session cookie is sent to other services on the same host name (cookies ignore the port).                                                                                                  | Low      | Browser behaviour. Give the office its own host name.                               |
| `/api/health` tells anyone the process id and uptime.                                                                                                                                          | Info     | Used to discover running servers.                                                   |
| The CSP allows inline styles.                                                                                                                                                                  | Info     | The webview needs them.                                                             |
| `npm audit`, shipped dependencies: 2 moderate (`minimatch` through `@fastify/static` → `glob`).                                                                                                | Moderate | No fix for the installed major. The glob patterns are not user input.               |
| `npm audit`, development dependencies: the rest of the 14 moderate (build and lint tools).                                                                                                     | Moderate | Fixing needs `--force` (breaking). Not shipped.                                     |

## Checked, nothing found

- **Auth bypass**: every route and both WebSockets. Before login: the static app, health, setup,
  login, passkey options and login. Hooks, usage and tasks need the token and a local request.
- **Session fixation** (new random token per login), **CSRF** (Origin check, `SameSite=Strict`),
  **cross-site WebSocket hijacking** and **DNS rebinding** (Origin and Host checks).
- **Command and argument injection**: no shell in the server; session and MCP names are validated;
  task prompts start with fixed text and lose escape characters before being pasted. (The status
  line bridge runs the user's own status line command through a shell, as Claude Code does.)
- **Path traversal**: conversation resume and delete (UUIDs), skill and character ids, asset
  manifests.
- **XSS**: no raw HTML or `eval` in the webview; terminal links open `http(s)` only.
- **Prototype pollution**: no nested write under a client-chosen key.
- **Logs and responses**: no password, code or session token logged. The setup code is printed on
  purpose. Logged-in clients receive MCP configs, secrets included, to edit them.

## Not checked

- The VS Code adapter and embedded server beyond their auth gate.
- The transcript parser, file watchers and hook event handler against hostile input (their input
  comes from local files and token holders).
- Image and JSON decoding against crafted files (external asset folders and imports are chosen by
  the logged-in user).
- The PTY host protocol (development only; a 0600 socket).
- Windows file permissions (`chmod` does little there).
- The dependencies' own code, TLS settings (Node's defaults), and timing side channels beyond the
  constant-time compares.
