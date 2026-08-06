# syntax=docker/dockerfile:1

# NOC has no native dependencies — storage is Node's built-in SQLite — so the
# same Dockerfile produces identical amd64 and arm64 images with no compilation.

# ---- Build the UI and compile the server --------------------------------
FROM node:24-alpine AS build
WORKDIR /app

# Copy manifests first so dependency layers cache across source changes.
COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/
RUN npm ci

COPY server ./server
COPY web ./web
RUN npm run build

# ---- Production dependencies only ---------------------------------------
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/
RUN npm ci --omit=dev --workspace=@noc/server && npm cache clean --force

# ---- Runtime -------------------------------------------------------------
FROM node:24-alpine AS runtime

ARG VERSION=dev
ENV NODE_ENV=production \
    NOC_VERSION=${VERSION} \
    NOC_CONFIG=/config/noc.yml \
    NOC_DATA=/data/noc.db \
    NOC_WEB_ROOT=/app/web/dist \
    NOC_PORT=8080

WORKDIR /app

# wget is used by the healthcheck; tini reaps zombies and forwards signals.
RUN apk add --no-cache tini wget \
    && mkdir -p /data /config \
    && chown -R node:node /data /config

COPY --from=deps  --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/server/dist ./server/dist
COPY --from=build --chown=node:node /app/web/dist ./web/dist
COPY --chown=node:node package.json ./
COPY --chown=node:node server/package.json ./server/

VOLUME ["/data", "/config"]
EXPOSE 8080

# Runs unprivileged. Reaching a Docker socket mounted directly still needs the
# host's docker group (see `group_add` in docker-compose.yml); the socket-proxy
# setup in the compose file avoids that entirely.
USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${NOC_PORT}/api/health >/dev/null || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--no-warnings=ExperimentalWarning", "server/dist/index.js"]

LABEL org.opencontainers.image.title="NOC" \
      org.opencontainers.image.description="Home lab network operations centre — Docker, host metrics, uptime checks and alerting" \
      org.opencontainers.image.source="https://github.com/authorTom/noc" \
      org.opencontainers.image.licenses="MIT"
