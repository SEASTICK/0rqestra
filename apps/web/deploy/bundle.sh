#!/usr/bin/env bash
# Builds the web app and packs what the droplet needs into orqestra-web.tar.gz (no node_modules, no secrets).
set -euo pipefail
cd "$(dirname "$0")/../../.."
npm run build:web -w @0rqestra/web
version="$(node -p 'require("./apps/desktop/package.json").version')"
tar -czf orqestra-web.tar.gz -C apps/web server.mjs src/server/proxy-rules.mjs dist site
echo "orqestra-web.tar.gz (version $version)"
