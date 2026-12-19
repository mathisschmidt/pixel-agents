# Pixel Agents office in a container: the office and its agents run as an
# unprivileged user and see only /workspace and their own home.
# See docs/isolated-install.md.
FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY . .
RUN npm ci --no-audit --no-fund \
 && npm run asyncapi:generate \
 && node esbuild.js --production \
 && npm run build:webview \
 && mkdir /out && npm pack --pack-destination /out

FROM node:24-bookworm-slim
ARG AGENT_UID=1000
ARG AGENT_GID=1000
RUN apt-get update \
 && apt-get install -y --no-install-recommends git openssh-client openssl ca-certificates curl \
      python3 make g++ \
 && rm -rf /var/lib/apt/lists/* \
 && groupmod -g "$AGENT_GID" node && usermod -u "$AGENT_UID" -g "$AGENT_GID" node
# gitleaks: repositories with a secret-scanning commit hook (this one) need it. Checksums
# are from the release's checksums file; update both with the version.
ARG GITLEAKS_VERSION=8.30.1
RUN case "$(dpkg --print-architecture)" in \
      amd64) arch=x64 sum=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;; \
      arm64) arch=arm64 sum=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;; \
      *) echo "no gitleaks for this architecture" >&2; exit 1 ;; \
    esac \
 && curl -fsSL -o /tmp/gitleaks.tgz "https://github.com/gitleaks/gitleaks/releases/download/v$GITLEAKS_VERSION/gitleaks_${GITLEAKS_VERSION}_linux_$arch.tar.gz" \
 && echo "$sum  /tmp/gitleaks.tgz" | sha256sum -c - \
 && tar xzf /tmp/gitleaks.tgz -C /usr/local/bin gitleaks \
 && rm /tmp/gitleaks.tgz
COPY --from=build /out/pixel-agents-*.tgz /tmp/
# Root-owned, so agents cannot edit the office or Claude Code.
RUN npm install -g /tmp/pixel-agents-*.tgz @anthropic-ai/claude-code && rm /tmp/*.tgz
COPY docker/entrypoint.sh /usr/local/bin/pixel-agents-entrypoint
RUN chmod 755 /usr/local/bin/pixel-agents-entrypoint \
 && install -d -o node -g node /workspace /home/node
USER node
ENV HOME=/home/node
WORKDIR /workspace
EXPOSE 3100
ENTRYPOINT ["pixel-agents-entrypoint"]
