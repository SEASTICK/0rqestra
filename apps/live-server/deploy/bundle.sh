#!/bin/sh
# Makes the source bundle the droplet builds from (only what the image needs), from the repo root:
#   sh apps/live-server/deploy/bundle.sh > live-server-src.tar.gz
set -eu
tar -czf - package.json package-lock.json tsconfig.base.json \
  apps/live-server/package.json apps/live-server/tsconfig.json apps/live-server/tsconfig.build.json \
  apps/live-server/Dockerfile apps/live-server/src apps/live-server/deploy
