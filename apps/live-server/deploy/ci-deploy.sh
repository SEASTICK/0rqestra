#!/bin/sh
# The only thing the GitHub Actions deploy key may run on the droplet (forced command in
# /root/.ssh/authorized_keys, see README "Deploy on push to main"). It reads a source bundle made by
# bundle.sh from standard input, unpacks it into a new folder and runs deploy.sh, which start-tests the
# new image on :8788 before switching. The tag comes from the client's command line and must look like
# gh-<commit>. Install: cp ci-deploy.sh /usr/local/bin/orqestra-live-deploy && chmod 755 it.
set -eu
TAG="${SSH_ORIGINAL_COMMAND:-}"
case "$TAG" in
  gh-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*) ;;
  *) echo "refused: expected gh-<commit>"; exit 2 ;;
esac
printf '%s' "$TAG" | grep -Eq '^gh-[0-9a-f]{7,40}$' || { echo "refused: bad tag"; exit 2; }
BASE=/opt/orqestra-live
DIR="$BASE/src-$TAG"
rm -rf "$DIR"
mkdir -p "$DIR"
# At most 20 MB from the client (the bundle is under 1 MB).
head -c 20000000 | tar -xzf - -C "$DIR"
cd "$DIR"
sh apps/live-server/deploy/deploy.sh "$TAG"
# Keep the three newest bundles from CI.
ls -1dt "$BASE"/src-gh-* 2>/dev/null | tail -n +4 | xargs -r rm -rf
