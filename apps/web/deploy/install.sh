#!/usr/bin/env bash
# Installs or updates the Orqestra web app's private test on the droplet (docs/webbhosting.md). Run as root from the
# folder where orqestra-web.tar.gz was unpacked to (it contains this script):
#
#   bash deploy/install.sh --check      only checks that the droplet has room (changes nothing)
#   bash deploy/install.sh              installs or updates, keeping the previous version for --rollback
#   bash deploy/install.sh --rollback   goes back to the previous version
#
# Asks for the publishable key and the two passwords the first time only; nothing secret is written to the screen,
# the logs or this folder. Port 8790 on 127.0.0.1; Caddy in front gives HTTPS and the passwords.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
target=/opt/orqestra-web
envfile=/etc/orqestra-web/env
caddyfile=/etc/caddy/orqestra-web.caddy
host="${ORQESTRA_WEB_HOST:-web.201-79-3-175.sslip.io}"
say() { printf '\n== %s\n' "$*"; }
fail() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }

check() {
  say "Checking the droplet"
  [ "$(id -u)" = 0 ] || fail "run as root"
  command -v docker >/dev/null || fail "docker is not installed"
  command -v caddy >/dev/null || fail "caddy is not installed"
  command -v curl >/dev/null || fail "curl is not installed"
  local mem disk
  mem=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
  disk=$(df -Pm / | awk 'NR==2 {print $4}')
  echo "free memory: ${mem} MB (needs 200), free disk: ${disk} MB (needs 1024), load: $(cut -d' ' -f1-3 /proc/loadavg)"
  [ "$mem" -ge 200 ] || fail "not enough free memory"
  [ "$disk" -ge 1024 ] || fail "not enough free disk"
  if ss -ltn 2>/dev/null | awk '{print $4}' | grep -q ':8790$' && ! systemctl is-active --quiet orqestra-web; then
    fail "port 8790 is used by something else"
  fi
  echo "ok"
}

rollback() {
  [ -d "$target.prev" ] || fail "there is no previous version"
  say "Going back to the previous version"
  rm -rf "$target.failed" && mv "$target" "$target.failed" && mv "$target.prev" "$target"
  systemctl restart orqestra-web
  health
}

health() {
  say "Checking that it answers"
  for _ in $(seq 1 20); do
    if curl -fsS -o /dev/null http://127.0.0.1:8790/ 2>/dev/null && curl -fsS http://127.0.0.1:8790/app/config.js 2>/dev/null | grep -q supabaseUrl; then
      echo "ok: http://127.0.0.1:8790 answers"
      return 0
    fi
    sleep 1
  done
  journalctl -u orqestra-web -n 30 --no-pager || true
  fail "the web app does not answer; run: bash deploy/install.sh --rollback"
}

case "${1:-}" in
  --check) check; exit 0 ;;
  --rollback) rollback; exit 0 ;;
  "") ;;
  *) fail "unknown option $1" ;;
esac

check
[ -f "$here/server.mjs" ] && [ -d "$here/dist" ] && [ -d "$here/site" ] || fail "run this from the unpacked orqestra-web.tar.gz"

say "Files"
rm -rf "$target.new" && mkdir -p "$target.new"
cp -r "$here/server.mjs" "$here/src" "$here/dist" "$here/site" "$here/admin" "$target.new/"
chmod -R a+rX "$target.new"
if [ -d "$target" ]; then rm -rf "$target.prev" && mv "$target" "$target.prev"; fi
mv "$target.new" "$target"
echo "installed in $target"

say "Settings ($envfile)"
mkdir -p /etc/orqestra-web
if [ ! -f "$envfile" ]; then
  read -rsp "Commercial's publishable key (sb_publishable_…): " key; echo
  case "$key" in sb_publishable_*) ;; *) fail "that is not a publishable key" ;; esac
  umask 077
  printf 'ORQESTRA_SUPABASE_URL=https://pcvfhmoedimxzpvsybkh.supabase.co\nORQESTRA_SUPABASE_PUBLISHABLE_KEY=%s\nORQESTRA_WEB_ADMIN=0\n' "$key" > "$envfile"
  unset key
  echo "written"
else
  echo "kept as it is"
fi
chmod 600 "$envfile"

say "Caddy ($caddyfile)"
if [ ! -f "$caddyfile" ]; then
  hashes=""
  for name in philip edwin; do
    read -rsp "Password for $name: " pw; echo
    [ "${#pw}" -ge 12 ] || fail "use at least 12 characters"
    hash=$(printf '%s' "$pw" | caddy hash-password 2>/dev/null | tail -n1)
    unset pw
    case "$hash" in '$2'*) ;; *) fail "caddy hash-password did not give a hash; run it by hand (docs/webbhosting.md)" ;; esac
    hashes="$hashes		$name $hash
"
  done
  sed -e "s/^web\.201-79-3-175\.sslip\.io {/$host {/" -e '/REPLACE_WITH_HASH/d' "$here/deploy/orqestra-web.caddy" \
    | awk -v h="$hashes" '{print} /basic_auth @site \{/ {printf "%s", h}' > "$caddyfile"
  grep -q 'orqestra-web.caddy' /etc/caddy/Caddyfile || echo 'import /etc/caddy/orqestra-web.caddy' >> /etc/caddy/Caddyfile
  echo "written"
else
  echo "kept as it is"
fi
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null || fail "caddy validate failed; nothing reloaded"
systemctl reload caddy

say "Service"
cp "$here/deploy/orqestra-web.service" /etc/systemd/system/orqestra-web.service
systemctl daemon-reload
systemctl enable orqestra-web >/dev/null 2>&1
systemctl restart orqestra-web
health
say "Done: https://$host (the browser asks for the password; /app/ is the app, /admin/ only with ORQESTRA_WEB_ADMIN=1 in $envfile)"
