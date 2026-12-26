#!/usr/bin/env bash
# Updates the DEV hosting worker to the build of pull request 473, in one step, on the worker machine. Run as root:
#   bash update-dev-worker.sh              build, check, install and restart
#   bash update-dev-worker.sh <worker.cjs> the same, with the file CI built (nothing is built here)
#   bash update-dev-worker.sh rollback     back to the release that ran before the last update
# It builds worker.cjs from the pinned commit of the public repository inside a throwaway container, and installs it only
# when it is byte for byte what CI built (the checksum below). Then it restarts orqestra-worker-dev, and goes back to the
# release before by itself when the new one does not come up. The Commercial worker's folder, settings and service are
# never touched, and no secret is read or printed.
set -euo pipefail
COMMIT=119f2853ce2e0a4a91a3132698cd4ee6465a8a7f
SHA=b6c15b539c2949c04a9e2503ad19301a2e4195b25ccf442a030dd4b1ca206107
VERSION=pr473-${COMMIT:0:7}
BASE=/opt/orqestra-worker-dev
die() { printf 'stopped: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root"
command -v docker >/dev/null && command -v node >/dev/null || die "docker and node are needed (the worker machine has both)"
[ -f /etc/systemd/system/orqestra-worker-dev.service ] || die "the Dev worker is not set up on this machine"
built=""
case "${1:-update}" in
  update|rollback) ;;
  *) [ -f "$1" ] || die "usage: update-dev-worker.sh [rollback | <worker.cjs that CI built>]"; built=$1 ;;
esac

# Restarts the Dev service and waits until hosting has started: "ready" is printed before that, so it is not enough. The
# same process has to be alive a while later, or a worker that crashes and is restarted would pass.
start() {
  local since pid
  since=$(date '+%Y-%m-%d %H:%M:%S')
  systemctl restart orqestra-worker-dev
  for _ in $(seq 1 30); do
    sleep 2
    if journalctl -u orqestra-worker-dev --since "$since" --no-pager | grep ': hosting only' >/dev/null; then
      pid=$(systemctl show -p MainPID --value orqestra-worker-dev)
      sleep 20
      if systemctl is-active -q orqestra-worker-dev && [ "$pid" = "$(systemctl show -p MainPID --value orqestra-worker-dev)" ]; then return 0; fi
      break
    fi
  done
  journalctl -u orqestra-worker-dev --since "$since" --no-pager | tail -n 20 >&2
  return 1
}
current() { basename "$(readlink "$BASE/current" 2>/dev/null || echo none)"; }
commercial() { echo "Commercial worker (not touched): $(systemctl is-active orqestra-worker || true)"; }

work=$(mktemp -d)
# The build container goes with the script, also when it is stopped half way or runs out of time.
box=orq-dev-build-$$
trap 'docker rm -f "$box" >/dev/null 2>&1 || true; rm -rf -- "$work"' EXIT

if [ "${1:-}" = rollback ]; then
  previous=$(cat "$BASE/previous" 2>/dev/null) || die "no earlier release is recorded"
  # The installer is kept from the update, so a rollback needs neither the network nor a build.
  bash "$BASE/installer.sh" switch "$previous"
  start || die "$previous did not start either: see journalctl -u orqestra-worker-dev"
  echo "The Dev worker runs $previous again."; commercial; exit 0
fi

mkdir "$work/src"
curl -fsSL "https://codeload.github.com/0rqestra/0rqestra/tar.gz/$COMMIT" | tar xz -C "$work/src" --strip-components=1

if [ -z "$built" ]; then
  echo "Building (a few minutes, stopped after ${ORQ_BUILD_MINUTES:-10})..."
  # Its own limits, so the workers on the machine keep their memory and processor. npm's last lines are shown when it fails.
  timeout -k 15s "${ORQ_BUILD_MINUTES:-10}m" docker run --init --name "$box" --memory 1500m --cpus 1 -v "$work/src:/w" -w /w node:24-bookworm \
    sh -c 'npm ci --ignore-scripts --no-audit --no-fund --fetch-timeout=60000 --fetch-retries=2 >/tmp/log 2>&1 && npm --prefix apps/cloud run build >>/tmp/log 2>&1 || { tail -n 30 /tmp/log; exit 1; }' \
    || die "the build failed or took too long: nothing installed. Use the file CI built instead"
  built="$work/src/apps/cloud/dist/worker.cjs"
fi
echo "$SHA  $built" | sha256sum -c - >/dev/null || die "the build is not what CI built: nothing installed"

installer="$work/src/apps/cloud/deploy/install-dev-release.sh"
previous=$(current)
if [ -f "$BASE/releases/$VERSION/worker.cjs" ]; then bash "$installer" switch "$VERSION"
else bash "$installer" install "$built" "$SHA" "$VERSION"; fi
install -m 700 "$installer" "$BASE/installer.sh"

if start; then
  if [ "$previous" != none ] && [ "$previous" != "$VERSION" ]; then echo "$previous" > "$BASE/previous"; fi
  echo "The Dev worker runs $VERSION. Before it: $previous."; commercial; exit 0
fi
if [ "$previous" != none ] && [ "$previous" != "$VERSION" ]; then
  bash "$installer" switch "$previous"
  start || die "the new release failed, and $previous did not start again: see the lines above"
  commercial
  die "the new release did not come up: back on $previous"
fi
die "the new release did not come up, and there is no earlier one to go back to"
