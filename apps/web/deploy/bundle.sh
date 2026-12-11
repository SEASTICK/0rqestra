#!/usr/bin/env bash
# Builds the web app and packs what the droplet needs into orqestra-web.tar.gz (no node_modules, no secrets, no tests).
# On the droplet: tar -xzf orqestra-web.tar.gz -C orqestra-web && bash orqestra-web/deploy/install.sh
set -euo pipefail
cd "$(dirname "$0")/../../.."
npm run build:web -w @0rqestra/web
version="$(node -p 'require("./apps/desktop/package.json").version')"
tar -czf orqestra-web.tar.gz -C apps/web --exclude='*.test.mjs' server.mjs src/server dist site admin deploy
echo "orqestra-web.tar.gz (version $version)"
