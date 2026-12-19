#!/bin/sh
# Serves HTTPS with a self-signed certificate (made once, kept in the data volume):
# through Docker's port forwarding the server no longer sees a loopback peer, so it
# refuses a login over plain HTTP. To use your own certificate, mount it and set
# PIXEL_AGENTS_TLS_CERT / PIXEL_AGENTS_TLS_KEY.
set -eu
DIR="$HOME/.pixel-agents/tls"
CERT=${PIXEL_AGENTS_TLS_CERT:-$DIR/cert.pem}
KEY=${PIXEL_AGENTS_TLS_KEY:-$DIR/key.pem}
if [ ! -f "$CERT" ] || [ ! -f "$KEY" ]; then
  mkdir -p "$DIR" && chmod 700 "$HOME/.pixel-agents" "$DIR"
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj /CN=localhost \
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" -keyout "$KEY" -out "$CERT" 2>/dev/null
  chmod 600 "$KEY"
fi
# GitHub over HTTPS: the helper reads GH_TOKEN (passed at run time) when git asks,
# so the token is never written to disk. git@github.com:o/r remotes are rewritten
# to https, so existing clones need no set-url.
git config --global credential.https://github.com.helper \
  '!f() { echo username=x-access-token; echo "password=$GH_TOKEN"; }; f'
git config --global url.https://github.com/.insteadOf git@github.com:
[ -z "${GIT_AUTHOR_NAME:-}" ] || git config --global user.name "$GIT_AUTHOR_NAME"
[ -z "${GIT_AUTHOR_EMAIL:-}" ] || git config --global user.email "$GIT_AUTHOR_EMAIL"
set -- --host 0.0.0.0 --port 3100 --tls-cert "$CERT" --tls-key "$KEY" "$@"
# Comma separated names, e.g. box.tailnet.ts.net
for h in $(echo "${PIXEL_AGENTS_ALLOWED_HOSTS:-}" | tr ',' ' '); do set -- "$@" --allowed-host "$h"; done
exec pixel-agents "$@"
