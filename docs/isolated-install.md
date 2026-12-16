# Isolated install (Linux, for IT and company use)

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
