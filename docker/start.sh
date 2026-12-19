#!/usr/bin/env bash
# Set up (first run) and start the office in Docker. See docs/isolated-install.md.
#   docker/start.sh                 set up if needed, build, start
#   docker/start.sh token [owner]   add or replace a GitHub token
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
DIR="$HOME/.config/pixel-agents"
SETTINGS="$DIR/office.env"
export TOKENS_FILE="$DIR/tokens.env"
mkdir -p "$DIR"

set_token() { # $1: owner, empty for the default token
  local name=GH_TOKEN token
  if [ -n "$1" ]; then
    [[ $1 =~ ^[A-Za-z0-9-]+$ ]] || { echo "Not a GitHub owner name: $1" >&2; return 1; }
    name="GH_TOKEN_$(echo "$1" | tr a-z- A-Z_)"
  fi
  read -rsp "Token for ${1:-your account (default)}, empty to skip: " token
  echo
  [ -n "$token" ] || return 0
  touch "$TOKENS_FILE"
  { grep -v "^$name=" "$TOKENS_FILE" || true; echo "$name=$token"; } >"$TOKENS_FILE.tmp"
  mv "$TOKENS_FILE.tmp" "$TOKENS_FILE"
}

if [ "${1:-}" = token ]; then
  set_token "${2:-}"
  echo "Saved. Run docker/start.sh to restart the office with it (running agents end)."
  exit
fi

docker compose version >/dev/null || { echo "Docker with Compose 2.24+ is required." >&2; exit 1; }

if [ ! -f "$SETTINGS" ]; then
  read -rp "Projects folder the agents may see [$PWD/workspace]: " ws
  ws=${ws:-$PWD/workspace}
  ws=${ws/#\~/$HOME}
  mkdir -p "$ws"
  echo "WORKSPACE=$(cd "$ws" && pwd)" >"$SETTINGS"
fi
if [ ! -f "$TOKENS_FILE" ]; then
  set_token ""
  while read -rp "Organisation name (empty to finish): " org && [ -n "$org" ]; do
    set_token "$org" || true
  done
  touch "$TOKENS_FILE"
fi

export AGENT_UID="${AGENT_UID:-$(id -u)}" AGENT_GID="${AGENT_GID:-$(id -g)}"
env_files=()
[ ! -f .env ] || env_files+=(--env-file .env)
env_files+=(--env-file "$SETTINGS")
docker compose "${env_files[@]}" up -d --build

echo "Office: https://localhost:3100"
sleep 3
docker compose "${env_files[@]}" logs office | grep -i "setup code" | tail -1 || true
