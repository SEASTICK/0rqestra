#!/usr/bin/env bash
# The SSH-free way to bootstrap CI deploys (0rqestra-ops/docs/demo-installation.md, "Konsolvägen"): run as root in DigitalOcean's
# web console (Droplet → Access → Launch Droplet Console), on each machine once. It replaces bootstrap-ci.sh steps
# 3–5 for when no computer has working SSH; existing SSH keys and users are left as they are.
#
# No private key is ever made, shown or kept here. Philip first runs `bash tools/deploy/bootstrap-ci.sh --console` on
# his own computer: it checks the GitHub environments, makes the deploy keys there, pipes each private half straight
# into its environment secret with gh, deletes them, and prints the commands below with the PUBLIC keys filled in:
#
#   curl -fsSLo /root/orq-bootstrap.sh https://raw.githubusercontent.com/0rqestra/0rqestra/<commit>/tools/deploy/console-bootstrap.sh
#   echo '<sha256>  /root/orq-bootstrap.sh' | sha256sum -c && bash /root/orq-bootstrap.sh <commit> worker '<worker public key>'
#   ... bash /root/orq-bootstrap.sh <commit> web '<web-staging public key>' '<web-production public key>'
#
# What it does, stopping at the first problem:
#   1. refuses to run unless this is the expected machine (its public IP from DigitalOcean's metadata) and each public
#      key is an ed25519 key with the comment bootstrap-ci.sh gives it (so staging and production cannot be swapped);
#   2. downloads the repository at exactly <commit> (a reviewed commit on main) and runs the read-only server checks;
#      on the worker any failed check stops here (before the first deploy worker.env and worker.cjs are only notes);
#   3. after a yes, runs the reviewed setup-ci.sh with the public key(s): restricted users, forced commands, sudoers
#      rules (nothing else changes);
#   4. prints this machine's host key line (public) and the bootstrap-ci.sh --known-hosts command that stores it;
#   5. web only, after a yes: builds the web bundle from the same commit in a throwaway Node 24 container and unpacks it
#      to /root/orqestra-web, ready for deploy/install.sh (which asks for the publishable key and the beta passwords).
# Running it again with new public keys replaces the old ones.
set -euo pipefail
umask 077
REPO="0rqestra/0rqestra"
declare -A EXPECTED_IP=([web]=201.79.3.175 [worker]=161.35.194.152)
METADATA="${ORQ_METADATA_URL:-http://169.254.169.254/metadata/v1/interfaces/public/0/ipv4/address}"
# Overridable only for the tests (tools/deploy/console-bootstrap.test.mjs).
WORK_BASE="${ORQ_WORK_BASE:-/root}"
HOST_KEY="${ORQ_HOST_KEY:-/etc/ssh/ssh_host_ed25519_key.pub}"
commit="${1:-}"
role="${2:-}"
usage() {
  echo "usage: console-bootstrap.sh <40-character commit on main> worker '<worker public key>'" >&2
  echo "       console-bootstrap.sh <40-character commit on main> web '<web-staging public key>' '<web-production public key>'" >&2
  exit 2
}
stop() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
say() { printf '\n== %s\n' "$*"; }
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || usage
case "$role" in worker) [ $# -eq 3 ] || usage ;; web) [ $# -eq 4 ] || usage ;; *) usage ;; esac
# A public key from bootstrap-ci.sh --console: one ed25519 key, with the comment that names what it is for.
pubkey() { # pubkey <value> <name>
  [[ "$1" =~ ^ssh-ed25519\ AAAAC3NzaC1lZDI1NTE5[A-Za-z0-9+/]{43,}={0,2}\ orqestra-$2-deploy$ ]] ||
    stop "that is not the public key for $2 (expected 'ssh-ed25519 AAAA... orqestra-$2-deploy'). A private key never goes here. Nothing was changed."
}
if [ "$role" = worker ]; then pubkey "$3" worker; else pubkey "$3" web-staging; pubkey "$4" web-production; fi
[ "$(id -u)" = 0 ] || stop "run as root (the DigitalOcean console logs in as root)."

say "Is this the $role machine?"
ip="$(curl -fsS --max-time 5 "$METADATA" || true)"
[ "$ip" = "${EXPECTED_IP[$role]}" ] || stop "this machine's public IP is '${ip:-unknown}', not ${EXPECTED_IP[$role]} ($role). Nothing was changed."
echo "yes: $ip"

work="$(mktemp -d "$WORK_BASE/orqestra-bootstrap.XXXXXX")"
trap 'rm -rf "$work"' EXIT

say "Repository at $commit"
curl -fsSL --max-time 120 "https://codeload.github.com/$REPO/tar.gz/$commit" | tar -xz -C "$work" --strip-components=1
[ -f "$work/tools/deploy/console-bootstrap.sh" ] || stop "that commit does not have this script; use a commit on main from after it was merged."
cmp -s "$0" "$work/tools/deploy/console-bootstrap.sh" || stop "this script differs from the one in $commit; download it again for that commit."

host_line="$ip $(cut -d' ' -f1-2 "$HOST_KEY")"

# The host key line is public: it lets GitHub Actions recognise this machine. Philip stores it from his computer.
known_hosts() { # known_hosts <role>
  say "Host key line for $1 (public, not a secret)"
  printf '%s\n' "$host_line"
  printf '\nOn your computer, in the repository (stores it in the right environments):\n'
  printf "  bash tools/deploy/bootstrap-ci.sh --known-hosts %s '%s'\n" "$1" "$host_line"
}

if [ "$role" = worker ]; then
  say "Server checks (read-only; worker.env and worker.cjs are expected to be missing before the first deploy)"
  bash "$work/apps/cloud/deploy/verify-server.sh" || stop "a server check failed (see FAIL above). Fix it first; nothing was changed."
  read -r -p "Continue with the deploy user? [y/N] " yes; [ "$yes" = y ] || stop "stopped before any change."
  say "Deploy user orqworker-deploy"
  WORKER_DEPLOY_PUBKEY="$3" bash "$work/apps/cloud/deploy/setup-ci.sh"
  known_hosts worker
  say "Done. Next: worker.env (0rqestra-ops/docs/demo-installation.md, section 4, step 7) after the six migrations."
  exit 0
fi

say "Server checks (read-only)"
free -m; df -h /; uptime
# Live listens on 8787 (Dev) and 8789 (Commercial); 8788/8790 (deploy start test) and 8797 (test instance) are only
# in use for a moment. The web app needs 8810-8814 free (or already its own).
ss -ltnp | grep -E ':(878[7-9]|8790|8797|881[0-4])\b' || echo "none of the ports 8787-8790/8797/8810-8814 is in use"
command -v docker >/dev/null || stop "docker is not installed here (deploy/install.sh needs it)."
command -v caddy >/dev/null || stop "caddy is not installed here (deploy/install.sh needs it)."
read -r -p "Continue with the deploy users? [y/N] " yes; [ "$yes" = y ] || stop "stopped before any change."

say "Deploy users orqweb-staging and orqweb-production"
STAGING_DEPLOY_PUBKEY="$3" PRODUCTION_DEPLOY_PUBKEY="$4" bash "$work/apps/web/deploy/setup-ci.sh"
known_hosts web

read -r -p "Build the web bundle from $commit for the first install? [y/N] " yes
[ "$yes" = y ] || { say "Done. The first install needs the bundle; run this again when ready."; exit 0; }
say "Web bundle (throwaway Node 24 container, at most 2 GB memory; nothing secret goes in)"
docker run --rm --memory=2g -e ELECTRON_SKIP_BINARY_DOWNLOAD=1 -e PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
  -v "$work:/src" -w /src node:24-bookworm bash -c 'npm ci --no-audit --no-fund && bash apps/web/deploy/bundle.sh'
rm -rf /root/orqestra-web && mkdir -p /root/orqestra-web
tar -xzf "$work/orqestra-web.tar.gz" -C /root/orqestra-web
say "Ready in /root/orqestra-web. Next, in this console (0rqestra-ops/docs/demo-installation.md, section 2):"
echo "  bash /root/orqestra-web/deploy/install.sh --check && bash /root/orqestra-web/deploy/install.sh && bash /root/orqestra-web/deploy/install.sh --staging"
