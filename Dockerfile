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
