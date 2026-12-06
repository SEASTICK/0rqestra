#!/bin/bash
# One-time (and repeatable) setup of the Dev and Commercial Live Event Servers on the one droplet, with
# the restricted CI deploy path. Run as root, from the repository root of a REVIEWED copy of main
# (a clone or an unpacked bundle.sh bundle), never from a CI upload:
#
#   COMMERCIAL_HOST=commercial.201-79-3-175.sslip.io \
#   DEV_DEPLOY_PUBKEY="ssh-ed25519 AAAA... live-deploy-dev" \
#   COMMERCIAL_DEPLOY_PUBKEY="ssh-ed25519 AAAA... live-deploy-commercial" \
#     bash apps/live-server/deploy/setup-environments.sh
#
# What it does (each step is idempotent):
# - installs the trusted deploy tool, the SSH forced command, the sudoers rule and the trusted
#   Dockerfile, and replaces the old /usr/local/bin/orqestra-live-deploy (ci-deploy.sh, which ran
#   the uploaded bundle's own deploy.sh as root) with a shim that refuses;
# - creates the deploy users orqdeploy-dev and orqdeploy-commercial (no password, no shell access:
#   sshd forces the command) and writes their authorized_keys when the public keys are given;
# - adds the commercial server next to dev: /etc/orqestra-live-commercial/env (commercial Supabase
#   project, LIVE_ENVIRONMENT=commercial), orqestra-live-commercial.service on 127.0.0.1:8789, and a
#   Caddy site for COMMERCIAL_HOST. The commercial container starts at its first deploy.
#
# Dev (Edwin's setup: orqestra-live, 127.0.0.1:8787, /etc/orqestra-live, the main Caddy site) is not
# changed, restarted or redeployed. Caddy is validated before every reload and restored on failure.
# No secrets are needed: the Supabase URLs and publishable keys are public values.
set -euo pipefail
umask 022
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd)"
: "${COMMERCIAL_HOST:?set COMMERCIAL_HOST, e.g. commercial.201-79-3-175.sslip.io}"
[[ "$COMMERCIAL_HOST" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || { echo "COMMERCIAL_HOST is not a host name" >&2; exit 2; }
for f in orqestra-live-deploy orqestra-live-ssh orqestra-live.sudoers orqestra-deploy-sshd.conf \
         orqestra-live-commercial.service trusted.Dockerfile trusted.Dockerfile.dockerignore ci-deploy.sh caddy-validate.sh; do
  [ -f "$HERE/$f" ] || { echo "missing $HERE/$f" >&2; exit 2; }
done
step() { echo "== $*"; }

step "trusted tools"
install -o root -g root -m 755 "$HERE/orqestra-live-deploy" /usr/local/sbin/orqestra-live-deploy
install -o root -g root -m 755 "$HERE/orqestra-live-ssh" /usr/local/bin/orqestra-live-ssh
install -d -o root -g root -m 755 /usr/local/share/orqestra-live
install -o root -g root -m 644 "$HERE/trusted.Dockerfile" /usr/local/share/orqestra-live/Dockerfile
install -o root -g root -m 644 "$HERE/trusted.Dockerfile.dockerignore" /usr/local/share/orqestra-live/Dockerfile.dockerignore
install -d -o root -g root -m 700 /var/lib/orqestra-live
# The old forced command ran uploaded code as root. Keep a copy, put the refusing shim in its place.
old=/usr/local/bin/orqestra-live-deploy
if [ -f "$old" ] && ! cmp -s "$old" "$HERE/ci-deploy.sh"; then cp -p "$old" "$old.before-$(date +%Y%m%d%H%M%S)"; fi
install -o root -g root -m 755 "$HERE/ci-deploy.sh" "$old"

step "sudoers"
tmp="$(mktemp)"
cp "$HERE/orqestra-live.sudoers" "$tmp"
visudo -c -q -f "$tmp" || { rm -f "$tmp"; echo "sudoers rule did not validate; nothing installed" >&2; exit 1; }
install -o root -g root -m 440 "$tmp" /etc/sudoers.d/orqestra-live
rm -f "$tmp"
visudo -c -q

step "deploy users"
for env in dev commercial; do
  user="orqdeploy-$env"
  home="/var/lib/$user"
  if ! id "$user" >/dev/null 2>&1; then
    useradd --system --user-group --create-home --home-dir "$home" --shell /bin/bash "$user"
  fi
  passwd -l "$user" >/dev/null
  # authorized_keys belongs to root, so the deploy user cannot change its own key or options.
  install -d -o root -g root -m 755 "$home/.ssh"
  var="${env^^}_DEPLOY_PUBKEY"
  key="${!var:-}"
  if [ -n "$key" ]; then
    [[ "$key" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [A-Za-z0-9@._-]+)?$ ]] || { echo "$var must be one ssh-ed25519 public key line" >&2; exit 2; }
    printf 'restrict,command="/usr/local/bin/orqestra-live-ssh %s" %s\n' "$env" "$key" > "$home/.ssh/authorized_keys.new"
    ssh-keygen -l -f "$home/.ssh/authorized_keys.new" >/dev/null
    chown root:root "$home/.ssh/authorized_keys.new"
    chmod 644 "$home/.ssh/authorized_keys.new"
    mv -f "$home/.ssh/authorized_keys.new" "$home/.ssh/authorized_keys"
    echo "$user: key installed ($(ssh-keygen -l -f "$home/.ssh/authorized_keys" | awk '{print $2}'))"
  elif [ ! -f "$home/.ssh/authorized_keys" ]; then
    echo "$user: no key yet (set $var and run again)"
  fi
done

step "sshd"
conf=/etc/ssh/sshd_config.d/50-orqestra-deploy.conf
backup=""
[ -f "$conf" ] && { backup="$(mktemp)"; cp -p "$conf" "$backup"; }
install -o root -g root -m 644 "$HERE/orqestra-deploy-sshd.conf" "$conf"
if ! sshd -t; then
  if [ -n "$backup" ]; then cp -p "$backup" "$conf"; else rm -f "$conf"; fi
  echo "sshd configuration did not validate; restored" >&2; exit 1
fi
[ -n "$backup" ] && rm -f "$backup"
systemctl reload ssh 2>/dev/null || systemctl reload sshd

step "commercial server"
install -d -o root -g root -m 700 /etc/orqestra-live-commercial
if [ ! -f /etc/orqestra-live-commercial/env ]; then
  cat > /etc/orqestra-live-commercial/env <<'ENV'
PORT=8080
LIVE_ENVIRONMENT=commercial
SUPABASE_URL=https://pcvfhmoedimxzpvsybkh.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_cZxw4TcMGI0sRCMAExPZ5w_VcT84BRZ
ENV
fi
chown root:root /etc/orqestra-live-commercial/env
chmod 600 /etc/orqestra-live-commercial/env
install -o root -g root -m 644 "$HERE/orqestra-live-commercial.service" /etc/systemd/system/orqestra-live-commercial.service
systemctl daemon-reload
avail=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
[ "$avail" -ge 450 ] || echo "warning: only ${avail} MB available; the commercial container may use up to 384 MB"

step "caddy"
site=/etc/caddy/orqestra-live-commercial.caddy
printf '# Commercial Live Event Server (setup-environments.sh).\n%s {\n\treverse_proxy 127.0.0.1:8789\n}\n' "$COMMERCIAL_HOST" > "$site.new"
cp -p /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.before-commercial"
[ -f "$site" ] && cp -p "$site" "$site.before"
mv -f "$site.new" "$site"
grep -qxF "import $site" /etc/caddy/Caddyfile || printf '\nimport %s\n' "$site" >> /etc/caddy/Caddyfile
# Validate with caddy.service's own environment: the main site's address is {$LIVE_HOST} from that environment.
if ! bash "$HERE/caddy-validate.sh" /etc/caddy/Caddyfile; then
  cp -p /etc/caddy/Caddyfile.before-commercial /etc/caddy/Caddyfile
  if [ -f "$site.before" ]; then mv -f "$site.before" "$site"; else rm -f "$site"; fi
  echo "Caddy configuration did not validate; restored, dev untouched" >&2; exit 1
fi
rm -f "$site.before"
systemctl reload caddy

step "check"
if curl -fsS --max-time 3 http://127.0.0.1:8787/healthz; then echo "  <- dev (unchanged)"; else echo "dev is not answering on 8787" >&2; fi
echo "Commercial: wss://$COMMERCIAL_HOST/v1/live after its first deploy (GitHub Actions, target commercial)."
