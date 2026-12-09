# The Dockerfile the droplet's deploy tool builds with (installed as
# /usr/local/share/orqestra-live/Dockerfile by setup-environments.sh, from reviewed main). The
# Dockerfile inside an uploaded bundle is never used, so a bundle cannot change how the image is built:
# the toolchain and the one runtime dependency (ws) are pinned here and installed before any file from
# the bundle is copied in, without install scripts. Only the TypeScript sources come from the bundle.
# Keep the versions in step with apps/live-server/Dockerfile and package-lock.json.

FROM node:24-alpine AS build
WORKDIR /repo/apps/live-server
RUN npm install --no-save --no-package-lock --ignore-scripts --no-audit --no-fund \
      ws@8.23.1 @types/ws@8.18.2 @types/node@24.19.2 typescript@6.0.3
# The sources are ES modules (tsconfig: NodeNext with verbatimModuleSyntax), which TypeScript only accepts
# with a package.json that says so. Written here rather than copied, so the bundle cannot change it.
RUN printf '{"name":"@0rqestra/live-server","private":true,"type":"module"}\n' > package.json
COPY tsconfig.base.json /repo/
COPY apps/live-server/tsconfig.json apps/live-server/tsconfig.build.json ./
COPY apps/live-server/src ./src
RUN npx --no-install tsc -p tsconfig.build.json

FROM node:24-alpine
ENV NODE_ENV=production PORT=8080
WORKDIR /app
RUN npm install --no-save --no-package-lock --ignore-scripts --no-audit --no-fund ws@8.23.1 && npm cache clean --force
RUN printf '{"name":"@0rqestra/live-server","private":true,"type":"module"}\n' > package.json
COPY --from=build /repo/apps/live-server/dist ./dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:${PORT}/healthz || exit 1
CMD ["node", "dist/main.js"]
