#!/bin/sh
# Builds and starts a new image on the droplet from a source bundle made by bundle.sh. Run as root
# in the folder where the bundle was unpacked:
#   sh apps/live-server/deploy/deploy.sh <tag>
# The previous tag is kept in /etc/orqestra-live/image.previous for a rollback:
#   sh apps/live-server/deploy/deploy.sh --rollback
#
# Once setup-environments.sh has installed the trusted tool, this only hands over to it (same start test,
# same image files, both environments): LIVE_ENV=dev|commercial picks the environment (default dev) and
# the tag must be gh-<commit>, e.g. gh-$(git rev-parse --short=12 HEAD). The steps below the hand-over
# are the original ones and run only on a droplet without the tool.
set -eu
TOOL=/usr/local/sbin/orqestra-live-deploy
if [ -x "$TOOL" ]; then
  if [ "${1:-}" = "--rollback" ]; then exec "$TOOL" rollback "${LIVE_ENV:-dev}"; fi
  sh apps/live-server/deploy/bundle.sh | "$TOOL" deploy "${LIVE_ENV:-dev}" "${1:?usage: deploy.sh gh-<commit> | --rollback}"
  exit 0
fi
if [ "${1:-}" = "--rollback" ]; then
  [ -f /etc/orqestra-live/image.previous ] || { echo "no previous image"; exit 1; }
  cp /etc/orqestra-live/image.previous /etc/orqestra-live/image
  systemctl restart orqestra-live
  echo "Rolled back to $(cat /etc/orqestra-live/image)"
  exit 0
fi
TAG="${1:?usage: deploy.sh <tag> | --rollback}"
docker build -f apps/live-server/Dockerfile -t "orqestra-live:$TAG" .
# Start test of the new image before it replaces the running one.
docker rm -f orqestra-live-check >/dev/null 2>&1 || true
docker run -d --name orqestra-live-check --env-file /etc/orqestra-live/env -p 127.0.0.1:8788:8080 "orqestra-live:$TAG" >/dev/null
ok=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS http://127.0.0.1:8788/healthz >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
docker rm -f orqestra-live-check >/dev/null
[ -n "$ok" ] || { echo "start test failed; nothing changed"; exit 1; }
[ -f /etc/orqestra-live/image ] && cp /etc/orqestra-live/image /etc/orqestra-live/image.previous
echo "IMAGE=orqestra-live:$TAG" > /etc/orqestra-live/image
systemctl enable orqestra-live >/dev/null 2>&1
systemctl restart orqestra-live
systemctl reload-or-restart caddy
sleep 2
curl -fsS http://127.0.0.1:8787/healthz && echo " <- deployed orqestra-live:$TAG"
