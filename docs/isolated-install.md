# Isolated install (for IT and company use)

Two ways: **Docker** (recommended, any OS with Docker) or a **dedicated Linux user** (script, Linux with systemd).

## Docker

```bash
export AGENT_UID=$(id -u) AGENT_GID=$(id -g)   # so the agents can write your projects
export WORKSPACE=/srv/workspace                # the only host folder the agents see
docker compose up -d --build
docker compose exec office claude              # then /login (the agent has its own login)
docker compose logs office | grep -i "setup code"
```

Open `https://localhost:3100`, accept the self-signed certificate warning once, enter the setup code, choose a password, turn on TOTP or a passkey. The port is published on the host's loopback only. For remote access put a TLS proxy in front (Tailscale Serve, Caddy) and set `ALLOWED_HOSTS=box.tailnet.ts.net`; to use your own certificate mount it and set `PIXEL_AGENTS_TLS_CERT` and `PIXEL_AGENTS_TLS_KEY`.

Dictation (mic button in the terminal): set `STT_URL` to an OpenAI-compatible speech-to-text service, e.g. the whisper.cpp server of VoiceMode on the host (`STT_URL=http://host.docker.internal:2022/v1`, optional `STT_LANGUAGE=fr`). The words are typed into the terminal without Enter. The browser needs HTTPS (or localhost) to use the microphone.

What the agents see: `/workspace` and their own home (a Docker volume holding the Claude login and the office's data). The container drops all capabilities and cannot gain privileges. Tools: git, ssh, gitleaks, node, Python, make, g++, Claude Code. Anything else means a derived image: `FROM` this one, `USER root`, install, `USER node`. Never mount `docker.sock` or your home: that removes the isolation. A Docker volume holds the office's password files next to the agents, same limit as below. Update: `git pull && docker compose up -d --build`.

### Setup script and GitHub tokens

Needs Docker with Compose 2.24 or newer. Run it from a clone **outside** the projects folder: agents can edit what is inside it, and this script and `compose.yaml` run on your host. From that clone:

1. **Create the tokens.** A fine-grained token covers one owner, so make one for your account and one per organisation (GitHub → Settings → Developer settings → Fine-grained tokens). Pick only the repositories the agents need, with **Contents: Read and write**. An organisation may have to approve its token.
2. **Run `./docker/start.sh`.** The first run asks for the projects folder and the tokens, then builds and starts the office.
3. **Log Claude in** (once): `docker compose exec office claude`, then `/login`.
4. **Open https://localhost:3100**, accept the self-signed certificate and enter the setup code the script printed.

Later:

- Start or update: `git pull && ./docker/start.sh`
- Add or renew a token: `./docker/start.sh token my-org` (your own account: `./docker/start.sh token`)
- Keep the task board in Linear: `./docker/start.sh linear` (asks for a Linear personal API key and the team key; saved in `tokens.env` as `PIXEL_AGENTS_LINEAR_API_KEY` and `PIXEL_AGENTS_LINEAR_TEAM`). Unlike the GitHub tokens, the office keeps this key to itself: its agents' terminals never get it.
- Stop: `docker compose stop`

Settings are in `~/.config/pixel-agents/office.env` (`WORKSPACE`, and optionally `BIND`, `ALLOWED_HOSTS`, `STT_URL`, `STT_LANGUAGE`). Tokens are in `tokens.env` next to it, mode 600: keep it outside the projects folder. Every agent can read all of these tokens from its environment, so give each one as little as possible. Git picks `GH_TOKEN_<OWNER>` from the remote's owner (capitals, `-` as `_`), else `GH_TOKEN`. A `GH_TOKEN` exported in your shell is no longer passed to the container.

## Linux user (no Docker)

The office and every agent it launches run as a dedicated unprivileged user (`agent`). A prompt-injected or misbehaving agent then cannot read the admin's `~/.ssh`, browser profile, other homes or cloud credentials, and has no `sudo` or `docker`. It only sees the shared project folder and its own home.

This is containment by Linux permissions, not a sandbox: agents still run arbitrary commands as `agent`, and can read the office's own password and session files (they live in `agent`'s `~/.pixel-agents`, 0700). Do not put secrets you would not give the agent in `/srv/workspace`.

## Requirements

- Linux with systemd, root access.
- Node >= 20 installed system-wide (not in a home folder), `git`, and the `acl` package.
- A Claude account for the agent user.

## Install

```bash
sudo ./scripts/install-isolated.sh --dry-run   # prints every command and the unit file, changes nothing
sudo ./scripts/install-isolated.sh
```

Settings (environment variables): `AGENT_USER` (agent), `SHARE_GROUP` (partage), `WORKSPACE` (/srv/workspace), `PORT` (3100), `PACKAGE` (npm name or a `.tgz` from `npm pack`), `ALLOWED_HOSTS` (comma separated, for remote access), `ADMIN_USER` (defaults to the user who ran sudo).

The script creates the user and group (no `wheel`, no `docker`), the setgid + ACL project folder, installs the office root-owned (so agents cannot edit it), installs Claude Code for `agent`, and enables a hardened systemd service (`NoNewPrivileges`, `PrivateTmp`, other homes hidden with `ProtectHome=tmpfs`).

## Then, by hand

1. `sudo -iu agent`, run `claude`, type `/login` (the agent has its own login; nothing is copied from the admin).
2. `journalctl -u pixel-agents | grep -i 'setup code'`, open `http://127.0.0.1:3100`, choose the password, turn on TOTP or a passkey, accept the hooks.
3. Put projects in `/srv/workspace`. Moved files keep their old group: run `sudo chgrp -R partage DIR && sudo setfacl -R -m g:partage:rwX -m d:g:partage:rwX DIR`. Log out and in again so your own session gets the group.
4. Git access for the agent: give it a restricted deploy key (`sudo -iu agent ssh-keygen -t ed25519`), never your own key.
5. Remote access: `ALLOWED_HOSTS=box.tailnet.ts.net` and `tailscale serve --bg 3100`, or run the office with `--tls-cert/--tls-key`.

## Check

```bash
id agent                          # no wheel, no docker
sudo -u agent ls /home/YOU        # Permission denied
sudo -u agent ls /srv/workspace   # works
```

Lost password: `sudo systemctl stop pixel-agents; sudo -u agent -H pixel-agents --reset-auth` prints a new setup code (stop it with Ctrl+C), then `sudo systemctl start pixel-agents`.

## Not done

Splitting the office and the agents into two users (so agents cannot read the office's files) needs code changes in the terminal launcher, hooks and transcript paths. Only the one-user layout above exists.
