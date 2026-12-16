#!/usr/bin/env bash
# Installs the Pixel Agents office as a systemd service under a dedicated, unprivileged
# Linux user, with a shared project folder. See docs/isolated-install.md.
# Run as root:  sudo ./scripts/install-isolated.sh [--dry-run]
# Settings (environment): AGENT_USER SHARE_GROUP WORKSPACE PORT PACKAGE ALLOWED_HOSTS ADMIN_USER
set -euo pipefail

AGENT_USER=${AGENT_USER:-agent}
SHARE_GROUP=${SHARE_GROUP:-partage}
WORKSPACE=${WORKSPACE:-/srv/workspace}
PORT=${PORT:-3100}
PACKAGE=${PACKAGE:-pixel-agents} # npm name, or a path to a .tgz made with `npm pack`
ALLOWED_HOSTS=${ALLOWED_HOSTS:-}  # comma separated, e.g. box.tailnet.ts.net
ADMIN_USER=${ADMIN_USER:-${SUDO_USER:-}}
UNIT=/etc/systemd/system/pixel-agents.service

DRY=0
[[ ${1:-} == --dry-run ]] && DRY=1
say() { printf '\n== %s\n' "$*"; }
run() { printf '+ %s\n' "$*"; ((DRY)) || "$@"; }

[[ $EUID -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }
[[ $PORT =~ ^[0-9]+$ ]] || { echo "PORT must be a number." >&2; exit 1; }
command -v systemctl >/dev/null || { echo "systemd is required." >&2; exit 1; }
command -v setfacl >/dev/null || { echo "Install the 'acl' package first." >&2; exit 1; }
command -v git >/dev/null || { echo "Install git first." >&2; exit 1; }

say "Node"
NODE=$(command -v node || true)
[[ -n $NODE ]] || { echo "Node >= 20 is required, installed system-wide." >&2; exit 1; }
NODE=$(readlink -f "$NODE")
[[ $NODE != /home/* && $NODE != /root/* ]] \
  || { echo "Node is in a home folder ($NODE); '$AGENT_USER' could not run it. Install it system-wide." >&2; exit 1; }
(( $("$NODE" -p 'process.versions.node.split(".")[0]') >= 20 )) || { echo "Node >= 20 is required." >&2; exit 1; }
echo "$NODE"

say "User and group (no sudo, no docker)"
getent group "$SHARE_GROUP" >/dev/null || run groupadd "$SHARE_GROUP"
id "$AGENT_USER" >/dev/null 2>&1 || run useradd --create-home --shell /bin/bash "$AGENT_USER"
run usermod -aG "$SHARE_GROUP" "$AGENT_USER"
if [[ -n $ADMIN_USER ]]; then run usermod -aG "$SHARE_GROUP" "$ADMIN_USER"; fi

say "Shared folder $WORKSPACE"
run install -d -m 2770 -g "$SHARE_GROUP" "$WORKSPACE"
run setfacl -R -m "g:$SHARE_GROUP:rwX" -m "d:g:$SHARE_GROUP:rwX" "$WORKSPACE"
run runuser -u "$AGENT_USER" -- git config --global --add safe.directory '*'

say "Office ($PACKAGE), installed root-owned so agents cannot edit it"
run npm install -g "$PACKAGE"
BIN=$(command -v pixel-agents || true)
((DRY)) && BIN=${BIN:-/usr/local/bin/pixel-agents}
[[ -n $BIN ]] || { echo "pixel-agents is not on PATH after install." >&2; exit 1; }
BIN=$(readlink -f "$BIN")

say "Claude Code for $AGENT_USER"
if ! runuser -u "$AGENT_USER" -- bash -lc 'command -v claude || test -x ~/.local/bin/claude' >/dev/null 2>&1; then
  run runuser -u "$AGENT_USER" -- bash -c 'curl -fsSL https://claude.ai/install.sh | bash'
fi

say "Service $UNIT"
AGENT_HOME=$(getent passwd "$AGENT_USER" | cut -d: -f6 || true)
AGENT_HOME=${AGENT_HOME:-/home/$AGENT_USER}
HOSTS=""
IFS=, read -ra H <<<"$ALLOWED_HOSTS"
for h in "${H[@]}"; do [[ -n $h ]] && HOSTS+=" --allowed-host $h"; done
UNIT_TEXT="[Unit]
Description=Pixel Agents office
After=network-online.target

[Service]
User=$AGENT_USER
SupplementaryGroups=$SHARE_GROUP
WorkingDirectory=$WORKSPACE
Environment=PATH=$AGENT_HOME/.local/bin:$(dirname "$NODE"):/usr/local/bin:/usr/bin
ExecStart=$NODE $BIN --port $PORT$HOSTS
UMask=0002
Restart=on-failure
# Other users' homes are replaced by an empty folder; only the agent's own home stays.
ProtectHome=tmpfs
BindPaths=$AGENT_HOME
NoNewPrivileges=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
"
if ((DRY)); then printf '%s' "$UNIT_TEXT"; else printf '%s' "$UNIT_TEXT" >"$UNIT"; fi
run systemctl daemon-reload
run systemctl enable --now pixel-agents

cat <<MSG

Done. Remaining by hand:
  1. Log in Claude Code as the agent:   sudo -iu $AGENT_USER   then run: claude   and type /login
  2. Read the setup code:               journalctl -u pixel-agents | grep -i 'setup code'
     Open http://127.0.0.1:$PORT, enter it, choose a password, turn on TOTP or a passkey.
  3. Put your projects in $WORKSPACE (log out and in again so your own session gets the group).
  4. Check the isolation:               sudo -u $AGENT_USER ls /home/${ADMIN_USER:-you}   (must say Permission denied)
Remote access: set ALLOWED_HOSTS and run 'tailscale serve --bg $PORT', or see the README (TLS flags).
MSG
