#!/bin/sh
# One-time setup of a fresh Ubuntu 24.04 droplet for the Live Event Server. Run as root:
#   LIVE_HOST=201-79-3-175.sslip.io sh setup-server.sh
# Installs Docker (Ubuntu's docker.io) and Caddy, opens only 22, 80 and 443, and installs the
# systemd unit. Needs no secrets: the Supabase URL and publishable key are public values.
set -eu
: "${LIVE_HOST:?set LIVE_HOST}"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q docker.io caddy ufw
systemctl enable --now docker

ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

mkdir -p /etc/orqestra-live
if [ ! -f /etc/orqestra-live/env ]; then
  cat > /etc/orqestra-live/env <<'ENV'
PORT=8080
SUPABASE_URL=https://wlwspolislzdkdqukdfd.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_bEQI3AWPKFpXuV14Mb_RjQ_Jfupwcbe
ENV
fi
chmod 600 /etc/orqestra-live/env

install -m 644 orqestra-live.service /etc/systemd/system/orqestra-live.service
install -m 644 Caddyfile /etc/caddy/Caddyfile
echo "LIVE_HOST=$LIVE_HOST" > /etc/default/caddy
mkdir -p /etc/systemd/system/caddy.service.d
printf '[Service]\nEnvironmentFile=/etc/default/caddy\n' > /etc/systemd/system/caddy.service.d/live-host.conf
systemctl daemon-reload
echo "Setup done. Deploy an image with deploy.sh."
