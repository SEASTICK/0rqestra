#!/usr/bin/env bash
# One command, once, from Philip's computer (Git Bash or WSL), so that GitHub Actions can deploy from then on
# (docs/automatisering.md). Run from the repository root on an up-to-date main, with gh signed in as an admin of the
# repository and root SSH access to both machines:
#
#   bash tools/deploy/bootstrap-ci.sh            everything below
#   bash tools/deploy/bootstrap-ci.sh --github   only steps 1–2 (GitHub environments and their checks)
#   bash tools/deploy/bootstrap-ci.sh --console [web|worker]
#                                                no SSH: steps 1–2, the keys (both machines, or only the one named) made
#                                                here with their private halves stored as in step 6 and deleted, then
#                                                the console-bootstrap.sh commands for DigitalOcean's console, with only
#                                                the PUBLIC keys
#   bash tools/deploy/bootstrap-ci.sh --known-hosts web|worker '<host key line>'
#                                                stores the line console-bootstrap.sh printed (no other step runs)
#
# What it does, stopping at the first problem:
#   1. GitHub environments web-staging, web-production, worker-production and supabase-commercial: only the branch main
#      may use them, and all but web-staging require a reviewer (the signed-in gh user) before every run;
#   2. checks that this is really so: exactly one branch rule, "main", no protected-branches rule, a required reviewer
#      on both production environments, and no deploy secret at repository level (where every branch could read it).
#      Anything else stops here, before any key exists or any machine is touched;
#   3. makes three deploy keys (web staging, web production, worker) in a temporary folder only you can read;
#   4. copies the reviewed deploy tools from this checkout to each machine and runs its setup-ci.sh with the public keys
#      (restricted users, forced commands, sudoers rules; nothing else on the machines changes);
#   5. reads each machine's host key line from the machine itself;
#   6. stores WEB_DEPLOY_KEY / WEB_KNOWN_HOSTS and WORKER_DEPLOY_KEY / WORKER_KNOWN_HOSTS in the environments (private
#      keys go from the file straight to gh's standard input: never on screen, on a command line or in the chat);
#   7. deletes the private keys.
# Running it again replaces the keys (the old ones stop working). No database, no paid resource and no Live server.
set -euo pipefail
REPO="${REPO:-0rqestra/0rqestra}"
WEB_HOST="${WEB_HOST:-201.79.3.175}"
WORKER_HOST="${WORKER_HOST:-161.35.194.152}"
MODE="${1:-all}"
case "$MODE" in all|--github|--console|--known-hosts) ;; *) echo "usage: bootstrap-ci.sh [--github | --console | --known-hosts web|worker '<line>']" >&2; exit 2 ;; esac
cd "$(git rev-parse --show-toplevel)"
say() { printf '\n== %s\n' "$*"; }
stop() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }

if [ "$MODE" = --known-hosts ]; then
  role="${2:-}" line="${3:-}"
  case "$role" in web) host="$WEB_HOST" ;; worker) host="$WORKER_HOST" ;; *) stop "usage: bootstrap-ci.sh --known-hosts web|worker '<host key line>'" ;; esac
  [[ "$line" =~ ^${host//./\\.}\ ssh-ed25519\ AAAAC3NzaC1lZDI1NTE5[A-Za-z0-9+/]{43,}={0,2}$ ]] ||
    stop "that is not $role's host key line (expected '$host ssh-ed25519 AAAA...', as console-bootstrap.sh printed it)."
  command -v gh >/dev/null || stop "gh is not installed (https://cli.github.com), then run gh auth login."
  if [ "$role" = web ]; then
    for env in web-staging web-production; do gh secret set WEB_KNOWN_HOSTS --env "$env" --repo "$REPO" --body "$line"; done
  else
    gh secret set WORKER_KNOWN_HOSTS --env worker-production --repo "$REPO" --body "$line"
  fi
  say "Done: the $role host key line is stored"
  exit 0
fi
ENVS=(web-staging web-production worker-production supabase-commercial)
PRODUCTION=(web-production worker-production supabase-commercial)
SECRETS=(WEB_DEPLOY_KEY WEB_KNOWN_HOSTS WORKER_DEPLOY_KEY WORKER_KNOWN_HOSTS SUPABASE_FUNCTIONS_TOKEN SUPABASE_ACCESS_TOKEN)

say "Checks"
command -v gh >/dev/null || stop "gh is not installed (https://cli.github.com), then run gh auth login."
[ "$(gh api "repos/$REPO" --jq .permissions.admin 2>/dev/null)" = true ] || stop "gh is not signed in as an admin of $REPO."
me_id="$(gh api user --jq .id)"
[[ "$me_id" =~ ^[0-9]+$ ]] || stop "could not read your GitHub user id."
echo "gh works"

say "1. GitHub environments (only main; production requires a reviewer)"
for env in "${ENVS[@]}"; do
  reviewers='[]'
  case " ${PRODUCTION[*]} " in *" $env "*) reviewers="[{\"type\":\"User\",\"id\":$me_id}]" ;; esac
  gh api -X PUT "repos/$REPO/environments/$env" --input - --silent <<< \
    "{\"reviewers\":$reviewers,\"prevent_self_review\":false,\"deployment_branch_policy\":{\"protected_branches\":false,\"custom_branch_policies\":true}}"
  gh api "repos/$REPO/environments/$env/deployment-branch-policies" --jq '.branch_policies[].name' | grep -qx main ||
    gh api -X POST "repos/$REPO/environments/$env/deployment-branch-policies" -f name=main -f type=branch --silent
done

say "2. Checking the environments"
for env in "${ENVS[@]}"; do
  policy="$(gh api "repos/$REPO/environments/$env" --jq '"\(.deployment_branch_policy.protected_branches) \(.deployment_branch_policy.custom_branch_policies)"')"
  [ "$policy" = "false true" ] || stop "$env does not use a custom branch rule (got: $policy). Settings > Environments > $env > Deployment branches: Selected branches, only main."
  rules="$(gh api "repos/$REPO/environments/$env/deployment-branch-policies" --jq '[.branch_policies[] | "\(.type // "branch"):\(.name)"] | sort | join(",")')"
  [ "$rules" = "branch:main" ] || stop "$env may be used by more than main ($rules). Remove the other rules under Settings > Environments > $env."
  echo "   $env: only main"
done
for env in "${PRODUCTION[@]}"; do
  n="$(gh api "repos/$REPO/environments/$env" --jq '[.protection_rules[]? | select(.type == "required_reviewers") | .reviewers[]?] | length')"
  [ "${n:-0}" -ge 1 ] || stop "$env has no required reviewer. Settings > Environments > $env > Required reviewers."
  echo "   $env: requires approval ($n reviewer(s))"
done
repo_secrets="$(gh api "repos/$REPO/actions/secrets" --paginate --jq '.secrets[].name')"
for s in "${SECRETS[@]}"; do
  ! grep -qx "$s" <<< "$repo_secrets" || stop "$s is a repository secret, readable from every branch. Delete it under Settings > Secrets and variables > Actions."
done
echo "   no deploy secret at repository level"
[ "$MODE" = --github ] && { say "Done (GitHub only)"; exit 0; }

if [ "$MODE" = --console ]; then
  only="${2:-all}"
  case "$only" in all) roles=(web-staging web-production worker) ;; web) roles=(web-staging web-production) ;; worker) roles=(worker) ;;
    *) stop "usage: bootstrap-ci.sh --console [web|worker]" ;; esac
  say "3. Deploy keys for the console route (private halves go straight to gh, never on screen)"
  command -v ssh-keygen >/dev/null || stop "ssh-keygen is missing (it comes with Git Bash)."
  commit="$(git rev-parse HEAD)"
  git fetch -q origin main && [ "$commit" = "$(git rev-parse origin/main)" ] || stop "use an up-to-date main (git switch main && git pull), so the console downloads the same reviewed commit."
  [ -f tools/deploy/console-bootstrap.sh ] || stop "this main has no tools/deploy/console-bootstrap.sh."
  dir="$(mktemp -d)"
  chmod 700 "$dir"
  trap 'for f in "$dir"/*; do [ -f "$f" ] && { shred -u "$f" 2>/dev/null || rm -f "$f"; }; done; rm -rf "$dir"' EXIT
  for k in "${roles[@]}"; do
    ssh-keygen -q -t ed25519 -N '' -C "orqestra-$k-deploy" -f "$dir/$k" < /dev/null
    if [ "$k" = worker ]; then gh secret set WORKER_DEPLOY_KEY --env worker-production --repo "$REPO" < "$dir/$k"
    else gh secret set WEB_DEPLOY_KEY --env "$k" --repo "$REPO" < "$dir/$k"; fi
    shred -u "$dir/$k" 2>/dev/null || rm -f "$dir/$k"
    echo "   $k: private key stored in its environment and deleted from this computer"
  done
  sum="$( (sha256sum tools/deploy/console-bootstrap.sh 2>/dev/null || shasum -a 256 tools/deploy/console-bootstrap.sh) | cut -d' ' -f1)"
  url="https://raw.githubusercontent.com/$REPO/$commit/tools/deploy/console-bootstrap.sh"
  [ "$only" = web ] || { say "In DigitalOcean's console on the worker ($WORKER_HOST), as root (only public keys below)"
  echo "curl -fsSLo /root/orq-bootstrap.sh $url && echo '$sum  /root/orq-bootstrap.sh' | sha256sum -c && bash /root/orq-bootstrap.sh $commit worker '$(cat "$dir/worker.pub")'"; }
  [ "$only" = worker ] || { say "In DigitalOcean's console on the web machine ($WEB_HOST), as root (only public keys below)"
  echo "curl -fsSLo /root/orq-bootstrap.sh $url && echo '$sum  /root/orq-bootstrap.sh' | sha256sum -c && bash /root/orq-bootstrap.sh $commit web '$(cat "$dir/web-staging.pub")' '$(cat "$dir/web-production.pub")'"; }
  say "Then"
  echo "The console prints the machine's host key line and a bootstrap-ci.sh --known-hosts command: run that here."
  echo "Until both are run, deploys stop at the missing host line and send nothing."
  exit 0
fi

say "3. SSH and the checkout"
[ -z "$(git status --porcelain -- apps/web/deploy apps/cloud/deploy)" ] || stop "apps/web/deploy or apps/cloud/deploy has local changes: use a clean main."
for h in "$WEB_HOST" "$WORKER_HOST"; do
  ssh -o BatchMode=yes -o ConnectTimeout=15 "root@$h" true || stop "no root SSH access to $h with your key."
done
dir="$(mktemp -d)"
chmod 700 "$dir"
trap 'rm -rf "$dir"' EXIT
for k in web-staging web-production worker; do
  ssh-keygen -q -t ed25519 -N '' -C "orqestra-$k-deploy" -f "$dir/$k"
done
echo "SSH to both machines works; 3 temporary deploy keys made"

say "4. Web machine $WEB_HOST"
tar -czf - apps/web/deploy | ssh "root@$WEB_HOST" 'rm -rf /root/orqestra-ci-web && mkdir -p /root/orqestra-ci-web && tar -xzf - -C /root/orqestra-ci-web'
ssh "root@$WEB_HOST" "STAGING_DEPLOY_PUBKEY='$(cat "$dir/web-staging.pub")' PRODUCTION_DEPLOY_PUBKEY='$(cat "$dir/web-production.pub")' bash /root/orqestra-ci-web/apps/web/deploy/setup-ci.sh"
web_known="$WEB_HOST $(ssh "root@$WEB_HOST" 'cut -d" " -f1-2 /etc/ssh/ssh_host_ed25519_key.pub')"

say "5. Worker machine $WORKER_HOST"
tar -czf - apps/cloud/deploy | ssh "root@$WORKER_HOST" 'rm -rf /root/orqestra-ci && mkdir -p /root/orqestra-ci && tar -xzf - -C /root/orqestra-ci'
ssh "root@$WORKER_HOST" "WORKER_DEPLOY_PUBKEY='$(cat "$dir/worker.pub")' bash /root/orqestra-ci/apps/cloud/deploy/setup-ci.sh"
worker_known="$WORKER_HOST $(ssh "root@$WORKER_HOST" 'cut -d" " -f1-2 /etc/ssh/ssh_host_ed25519_key.pub')"

say "6. Secrets in the environments"
gh secret set WEB_DEPLOY_KEY --env web-staging --repo "$REPO" < "$dir/web-staging"
gh secret set WEB_DEPLOY_KEY --env web-production --repo "$REPO" < "$dir/web-production"
gh secret set WORKER_DEPLOY_KEY --env worker-production --repo "$REPO" < "$dir/worker"
for env in web-staging web-production; do gh secret set WEB_KNOWN_HOSTS --env "$env" --repo "$REPO" --body "$web_known"; done
gh secret set WORKER_KNOWN_HOSTS --env worker-production --repo "$REPO" --body "$worker_known"
echo "stored in web-staging, web-production and worker-production"

say "Done"
echo "The private keys are deleted from this computer. From now on:"
echo "  - the web app: Actions -> Deploy web app (staging on every push to main; production waits for your approval)"
echo "  - the worker:  Actions -> Deploy cloud worker (deploy waits for your approval; rollback, status, verify)"
