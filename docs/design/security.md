# Securing the standalone office (branch `security-patch`)

Goal: a standalone Pixel Agents instance is safe to expose on the internet **by default**. It gives
whoever gets in a shell on the machine: design for that.

## Decisions (from the owner)

- There is one security posture, the exposed one. No opt-out flag.
- **No token in any URL** (no `?token=`, no `standalone-token` bookmark, no `--rotate-token`).
- **A password is mandatory.** A server without one gives access to nothing.
- **No anonymous read-only view.** Not logged in = login or setup screen only, on HTTP and every WebSocket.
- TOTP and passkeys can be added on top.
- Sessions are stored server side, listed with their device, and revocable.
- **Settings → Security** opens a dialog holding every security control, sessions included.

## Assumptions (change them if the owner says otherwise)

- "Exposed by default" is about protection, not about listening: the default bind stays 127.0.0.1.
- First setup: the CLI prints a one-time setup code (short-lived, single use, never in a URL) typed
  into the setup screen to choose the password. Recovery: a CLI flag run on the host (`--reset-auth`).
- TOTP is a second factor after the password (with one-time recovery codes). A passkey with user
  verification is a full login by itself.
- Machine-to-machine routes on the host (hooks, usage, task board) keep their Bearer token, and
  refuse requests that came through a proxy or from another machine.
- The VS Code surface (embedded server, Bearer token) is unaffected and must keep working.

## Steps, in order (one task each)

1. **Mandatory login.** Setup code, mandatory password, remove the URL token and the read-only tier
   (`wsAuth.ts`, `passwordGate.ts`, `httpServer.ts`, `cli.ts`, webview transport), `--reset-auth`.
2. **Sessions and the Security dialog.** Server-side store (hashed ids, mode 0600): device from the
   User-Agent, IP, created, last seen, expiry (idle and absolute). Revoke one or all others, closing
   their sockets; a password change revokes all. Dialog: change password, sessions. Sensitive
   actions ask for the password again.
3. **TOTP.** RFC 6238 with Node crypto, replay refused, QR and secret, recovery codes (hashed).
4. **Passkeys.** `@simplewebauthn/server` and `/browser`; add, name, remove; RP ID from the allowed
   host; needs HTTPS or localhost.
5. **HTTPS and hardening.** `--tls-cert` / `--tls-key`; refuse plain HTTP logins from another machine
   unless behind a local TLS proxy; per-client rate limit (trust `X-Forwarded-For` from a loopback
   proxy only) with backoff; HSTS, CSP, anti-framing, nosniff, Referrer-Policy; Origin checks;
   request and message size limits; a login log, shown in the dialog.
6. **Security audit.** Review the whole code base and fix what is found: auth bypass, session
   fixation, CSRF, cross-site WebSocket hijacking, DNS rebinding, XSS, command and argument
   injection, path traversal, unsafe imports (zip, PNG, JSON), prototype pollution, SSRF (MCP probe),
   denial of service, secrets in logs, responses or files, file permissions, `npm audit`. Write
   `docs/security-audit.md`: each finding, its severity, fixed or not, and what was not checked.

## Rules for every step

- Work only in `/home/drwho/workspace/pixel-agents-security` (worktree of branch `security-patch`).
  Never merge into `develop` or `main`, never restart or kill a running office.
- Read `CLAUDE.md`, `docs/claude/server-runtime.md` and `protocol.md`. Protocol changes go through
  `core/asyncapi.yaml`. Test a server with `--data-dir <temp dir> --port <free port>`.
- Tests with the code; `npm run build` and `npm test` pass; update the standalone Playwright specs
  you break. Never run the VS Code e2e specs.
- Commit and `git push -u origin security-patch`. Never bypass the pre-commit hook.
- When your step is committed and pushed, and only then, add the next one (none after step 6):

  ```bash
  node /home/drwho/workspace/pixel-agents/dist/hooks/pixel-agents-task.js add --role pixel_agent \
    --title "Security <N>/6 - <step name>" \
    --details "Read /home/drwho/workspace/pixel-agents-security/docs/design/security.md and do step <N>, following its rules for every step."
  ```

  If you cannot finish a step, do not add the next: say what blocks and ask.
