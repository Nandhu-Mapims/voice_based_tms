# syntax=docker/dockerfile:1
# One Dockerfile, three images:  --target server | worker | web
ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-alpine AS base
WORKDIR /app
# Every workspace manifest is needed for `npm ci` to accept the lockfile.
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY worker/package.json worker/
COPY client/package.json client/
COPY e2e/package.json e2e/

FROM base AS server-deps
RUN npm ci --omit=dev --workspace=server --no-audit --no-fund

FROM base AS worker-deps
RUN npm ci --omit=dev --workspace=worker --no-audit --no-fund

FROM base AS client-build
RUN npm ci --workspace=client --include=dev --no-audit --no-fund
COPY client client
RUN npm run build --workspace=client

FROM node:${NODE_VERSION}-alpine AS server
ENV NODE_ENV=production
WORKDIR /app
COPY --from=server-deps /app ./
COPY shared/src shared/src
COPY server/src server/src
COPY server/migrations server/migrations
COPY server/seeds server/seeds
WORKDIR /app/server
USER node
EXPOSE 2005
CMD ["node", "src/index.js"]

FROM node:${NODE_VERSION}-alpine AS worker
ENV NODE_ENV=production
WORKDIR /app
COPY --from=worker-deps /app ./
COPY shared/src shared/src
# The SLA jobs share the server's models; they need only mongoose, which the worker installs.
COPY server/src server/src
COPY worker/src worker/src
WORKDIR /app/worker
USER node
CMD ["node", "src/index.js"]

# Caddy serves the built client and proxies /api to the server, terminating HTTPS.
FROM caddy:2-alpine AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=client-build /app/client/dist /srv
