#!/usr/bin/env bash
# worker-remote.sh <deploy|rollback|status|verify> [worker.cjs]
# Runs one command on the worker machine through the worker deploy key (sshd forces /usr/local/bin/orqestra-worker-ssh).
# Reads the key and the host key line from KEY and KNOWN_HOSTS, the address from HOST. The key file exists only during
# the call. DEPLOY_USER picks another restricted user (the Dev worker's: orqworker-dev-deploy).
set -euo pipefail
action="${1:?action}"; file="${2:-}"
case "$action" in deploy|rollback|status|verify) ;; *) echo "unknown action $action" >&2; exit 2 ;; esac
: "${KEY:?}" "${KNOWN_HOSTS:?}" "${HOST:?}"
umask 077
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
# shellcheck source=deploy-key.sh
. "$(dirname "$0")/deploy-key.sh"
write_key "$dir/key"
printf '%s\n' "$KNOWN_HOSTS" > "$dir/known_hosts"
opts=(-i "$dir/key" -o IdentitiesOnly=yes -o UserKnownHostsFile="$dir/known_hosts" -o StrictHostKeyChecking=yes -o BatchMode=yes -o ConnectTimeout=20)
if [ "$action" = deploy ]; then
  [ -f "$file" ] || { echo "no worker.cjs" >&2; exit 2; }
  sum="$(sha256sum "$file" | cut -d' ' -f1)"
  version="gh-$(date -u +%Y%m%d-%H%M%S)-${GITHUB_SHA::12}"
  echo "Release $version ($sum)"
  # shellcheck disable=SC2029
  ssh "${opts[@]}" "${DEPLOY_USER:-orqworker-deploy}@$HOST" "deploy $version $sum" < "$file"
else
  # shellcheck disable=SC2029
  ssh "${opts[@]}" "${DEPLOY_USER:-orqworker-deploy}@$HOST" "$action" < /dev/null
fi
