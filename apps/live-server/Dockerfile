# 0rqestra Live Event Server. Build from the repository root:
#   docker build -f apps/live-server/Dockerfile -t orqestra-live .
#   docker run -p 127.0.0.1:8787:8080 --env-file /etc/orqestra-live/env orqestra-live
#
# The service is built on its own, outside the npm workspace (the workspace's lockfile also covers
# the desktop app and Electron). Versions are pinned exactly to the ones in package-lock.json; ws, the
# only runtime dependency, has no dependencies of its own.

FROM node:24-alpine AS build
WORKDIR /repo
COPY tsconfig.base.json ./
WORKDIR /repo/apps/live-server
COPY apps/live-server/package.json ./
RUN npm install --no-save --no-package-lock --ignore-scripts --no-audit --no-fund ws@8.23.1 @types/ws@8.18.2 @types/node@24.19.2 typescript@6.0.3
COPY apps/live-server/tsconfig.json apps/live-server/tsconfig.build.json ./
COPY apps/live-server/src ./src
RUN npx tsc -p tsconfig.build.json

FROM node:24-alpine
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY apps/live-server/package.json ./
RUN npm install --omit=dev --no-package-lock --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY --from=build /repo/apps/live-server/dist ./dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:${PORT}/healthz || exit 1
CMD ["node", "dist/main.js"]
