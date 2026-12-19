# Pixel Agents — Compressed Reference

Pixel art office where AI agents (Claude Code terminals today, any tool tomorrow) become animated characters. Ships as a **VS Code extension** and an **`npx pixel-agents` standalone CLI** from the same source tree.

`CONTEXT.md` is the canonical glossary — read it for what terms like Agent, Sub-agent, Teammate, Lead, Adopt, or Headless agent mean here, and use its vocabulary in code, comments, and docs.

## Architecture (short)

Strict layering: `core/` depends on nothing; `server/` depends only on `core/`; `webview-ui/` depends only on `core/`; `adapters/vscode/` depends on `core/` and `server/`. The standalone CLI never imports `adapters/vscode/` and vice versa. Both surfaces compose the same `AgentRuntime` (`server/src/agentRuntime.ts`); only the `StateAdapter`, `MessageTransport` and `TerminalAdapter` differ. Hub-and-spoke: hooks and JSONL transcripts → `HookProvider.normalizeHookEvent` → `AgentEvent` → `AgentRuntime` → `AgentStateStore` → broadcast over `PostMessageTransport` (VS Code) or `WebSocketTransport` (standalone). New CLI integration = one subdirectory under `server/src/providers/hook/<id>/`.

Top level: `core/` (protocol + interfaces), `server/`, `adapters/vscode/`, `webview-ui/` (React 19 + Canvas), `e2e/` (Playwright), `scripts/`, `docs/`. The full annotated file map is in `docs/claude/architecture.md`.

## Hard rules

- **`core/asyncapi.yaml` is the protocol's single source of truth.** Never edit `core/src/messages.ts` by hand: change the YAML, run `npm run asyncapi:generate`. CI fails on any drift. Pinned to AsyncAPI 3.0.0.
- **`createTransport()` is the only runtime branching point in the UI**; everything else uses `MessageTransport`.
- **No transport call outside the store's broadcast layer** (`server/`). No module calls a transport method directly.
- **Never rewrite a settings.json shape we did not author**; hooks consent is asked before the first write; hooks-off is persisted only after a successful uninstall (`docs/claude/lessons-and-decisions.md` → Key Decisions).
- **Standalone gives nothing without a session**: `/ws` and `/terminal/:agentId` refuse before anything is sent; there is no read-only tier and no token in a URL. Never treat a network position alone as proof of identity.
- **Use the `CONTEXT.md` vocabulary** (Agent, Sub-agent, Teammate, Lead, Asleep, Directory…).
- **UI**: pixel art only (`borderRadius: 0`, hard shadows, text in the system sans-serif, 8×8 icons at whole-number scale, numbers through `PixelText`). ESLint rules `no-inline-colors`, `pixel-shadow` are errors.
- **Music**: the order of random draws in the composer is part of the song-code format; `musicComposer.test.ts` pins it.
- **Tests**: never run the VS Code e2e specs (`e2e/tests/claude/**`) without asking the user first, only once at the end of an implementation, never from a subagent. Standalone specs and unit tests are fine. Read `e2e/README.md` → "Mocking model & rules" before writing a spec. Tests never invoke the real `claude`.

## Where the detail lives (read the one for your area)

| Working on…                                                                                              | Read                                      |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| File map, who owns what, distribution                                                                    | `docs/claude/architecture.md`             |
| Wire protocol, AsyncAPI, transports, reconnect                                                           | `docs/claude/protocol.md`                 |
| `HookProvider`, `TeamProvider`, Lead/Teammate/Sub-agent detection, background spawns                     | `docs/claude/providers-and-teams.md`      |
| `AgentRuntime`, store, router, HTTP/WS gate, `~/.pixel-agents/` persistence                              | `docs/claude/server-runtime.md`           |
| Status detection (hooks vs heuristic), timers, context gauge                                             | `docs/claude/agent-status.md`             |
| Task board, Asleep agents, Skills, MCP servers, Monitor, conversations sidebar, usage bars, quitting     | `docs/claude/standalone-features.md`      |
| Rendering, characters FSM, Directories + one-character-one-session, mobile shell, radio, Characters view | `docs/claude/office-ui.md`                |
| Layout editor, furniture/floor/wall assets, sprites                                                      | `docs/claude/layout-editor-and-assets.md` |
| Vitest and Playwright details, CI reproduction                                                           | `docs/claude/testing.md`                  |
| Lessons learned, manual hook testing, asset import pipeline, key decisions                               | `docs/claude/lessons-and-decisions.md`    |

Other docs: `CONTEXT.md` (glossary), `docs/adr/`, `docs/design/`, `docs/ROADMAP.md`, `e2e/README.md`.

## Build & Dev

**npm workspaces monorepo** (`server`, `webview-ui`). A single `npm install` at the root installs deps for all workspaces; `cd webview-ui && npm install` is redundant.

```bash
npm install                # installs root + workspaces in one shot
npm run compile            # asyncapi:generate, check-types, lint, esbuild, vite
npm run build              # alias for compile
npm run package            # production build (esbuild --production)
npm test                   # webview + server vitest
npm run e2e                # Playwright
```

`esbuild.js` runs three bundles:

1. **Extension** (`dist/extension.js`) from `adapters/vscode/extension.ts`. External: `vscode`.
2. **CLI** (`dist/cli.js`) from `server/src/cli.ts`. Externals pulled at install time (`fastify`, `@fastify/*`).
3. **Hook scripts** (`dist/hooks/claude-hook.js`) from `server/src/providers/hook/claude/hooks/claude-hook.ts`. CJS, shebang.

`define: { 'process.env.PIXEL_AGENTS_VERSION': JSON.stringify(version) }` stamps the package version into all bundles.

**Watch mode**:

```bash
npm run watch                       # parallel esbuild watch + tsc --noEmit watch
cd webview-ui && npm run dev        # Vite dev server (separate terminal)
```

The webview Vite dev server is **not** included in `npm run watch` — it has to be run separately.

`/loading.html` on the Vite dev server shows the loading screen alone (`loading.html` + `src/loadingPreview.tsx`, dev only, not part of the build), for editing it with hot reload.

**Updating a running office without ending its agents (development only)**: `pixel-agents --pty-host` keeps the agents' terminals in a separate long-lived process (`dist/pty-host.js`, socket `~/.pixel-agents/pty-host/host.sock`, override with `--pty-host-socket`), so a server restart leaves them running and the next server reattaches them (same id, look, screen). The shipped default keeps them in process and ends them with the server. Details: `docs/design/standalone-terminal.md` → "PTY host".

**F5 in VS Code** launches the Extension Development Host with the local extension loaded.

### CI

Single workflow runs (in order): install, lint, `asyncapi:validate`, `asyncapi:generate` + drift check, `e2e:inventory` + drift check, `check-types`, `test:server`, `test:webview`, `e2e` (3-OS x 3-shard matrix: Linux, macOS, Windows), `package`, then a PR-only Vercel preview deploy of the combined Allure report (gated on secrets; gracefully skips on forks, non-blocking on failure). Pushes to `main` run the checks but never deploy to Vercel.

The drift checks are the central guarantees: `core/asyncapi.yaml` ↔ `core/src/messages.ts` stay in lockstep; `e2e/README.md` stays in sync with the spec list.

## TypeScript Constraints

- **No `enum`** (`erasableSyntaxOnly` in webview) — use `as const` objects (`TileType`, `CharacterState`, `Direction`, `EditTool`).
- **`import type`** required for type-only imports (`verbatimModuleSyntax` in webview; convention in extension).
- **`noUnusedLocals` / `noUnusedParameters`** — strict everywhere.
- **`.js` extensions** on all relative imports in extension + server (Node16 module resolution).
- **Module Node16, target ES2022** in the extension/server. **`erasableSyntaxOnly`, `verbatimModuleSyntax`, `noFallthroughCasesInSwitch`** in the webview.

## Constants Policy

All magic numbers and strings are centralized — never inline:

| Where                              | What lives there                                                                                                                        |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `server/src/constants.ts`          | All timing/scanning constants (`PERMISSION_TIMER_DELAY_MS`, `TEXT_IDLE_DELAY_MS`, scanner intervals) shared by extension and standalone |
| `adapters/vscode/constants.ts`     | VS Code-only IDs, command names, workspace state keys                                                                                   |
| `core/src/constants.ts`            | Protocol-level constants (e.g., transport state names)                                                                                  |
| `webview-ui/src/constants.ts`      | Webview magic numbers (grid, animation, rendering, camera, zoom, editor, game logic) + canvas overlay rgba strings                      |
| `webview-ui/src/index.css` `:root` | CSS custom properties (`--pixel-bg`, `--pixel-border`, `--pixel-accent`, ...) for React inline styles and CSS                           |
| `webview-ui/src/office/types.ts`   | Re-exports grid constants from `constants.ts` for convenience                                                                           |

## Error Handling

- **Try-catch with graceful degradation** — errors logged but never crash the extension.
- **Malformed JSONL lines** silently ignored (catch block in `processTranscriptLine`).
- **Missing assets** logged with warning, operation continues with null/fallback.
- No centralized error reporting or telemetry.

## Logging

Use `console.log`/`error`/`warn` with prefixed context:

- Extension: `[Pixel Agents]`, `[Extension]`
- Asset loading: `[AssetLoader]`
- Webview: `[Webview]`

## Project Identity

- Extension ID: `pablodelucca.pixel-agents` (VS Code Marketplace + Open VSX)
- npm package: `pixel-agents` (CLI bin: `pixel-agents`)
- GitHub: `https://github.com/pixel-agents-hq/pixel-agents`
- License: MIT
