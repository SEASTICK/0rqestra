#!/bin/sh
# A second, isolated Live Event Server instance on the SAME droplet, for the phase 8 two-computer test. No extra
# cost: no new droplet, no new service. The production container (orqestra-live, 127.0.0.1:8787) is not touched:
# the test container has its own name, port (127.0.0.1:8797), image tag and systemd unit, and Caddy gets one extra
# site block for the test host. It talks to the same Supabase project with the same public values (it holds no
# secret); isolation comes from the test accounts and the test shared project (row-level security), see
# docs/manager-fas8-tvadatorstest.md.
#
# Needs the owner's approval before it is run (it changes the production droplet's Caddy configuration).
# Run as root in the folder where a bundle from bundle.sh was unpacked:
#   TEST_HOST=test.201-79-3-175.sslip.io sh apps/live-server/deploy/test-instance.sh up <tag>
#   sh apps/live-server/deploy/test-instance.sh down        # removes the test instance and its Caddy block
#   sh apps/live-server/deploy/test-instance.sh status
set -eu
UNIT=/etc/systemd/system/orqestra-live-test.service
SITE=/etc/caddy/orqestra-live-test.caddy
case "${1:-}" in
  up)
    TAG="${2:?usage: test-instance.sh up <tag>}"
    : "${TEST_HOST:?set TEST_HOST, e.g. test.201-79-3-175.sslip.io}"
    # Memory check: the test container is capped at 256 MB; refuse when the droplet has less than 400 MB available.
    avail=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
    [ "$avail" -ge 400 ] || { echo "only ${avail} MB available; not starting the test instance"; exit 1; }
    docker build -f apps/live-server/Dockerfile -t "orqestra-live:test-$TAG" .
    install -d /etc/orqestra-live-test
    cp /etc/orqestra-live/env /etc/orqestra-live-test/env
    chmod 600 /etc/orqestra-live-test/env
    echo "IMAGE=orqestra-live:test-$TAG" > /etc/orqestra-live-test/image
    cat > "$UNIT" <<'UNITFILE'
[Unit]
Description=0rqestra Live Event Server (phase 8 test instance)
After=docker.service network-online.target
Requires=docker.service

[Service]
EnvironmentFile=/etc/orqestra-live-test/image
ExecStartPre=-/usr/bin/docker rm -f orqestra-live-test
ExecStart=/usr/bin/docker run --rm --name orqestra-live-test \
  --env-file /etc/orqestra-live-test/env \
  -p 127.0.0.1:8797:8080 \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  --memory 256m --pids-limit 128 \
  --log-driver journald \
  ${IMAGE}
ExecStop=/usr/bin/docker stop -t 10 orqestra-live-test
Restart=on-failure
RestartSec=3
UNITFILE
    systemctl daemon-reload
    systemctl restart orqestra-live-test
    for i in 1 2 3 4 5 6 7 8 9 10; do curl -fsS http://127.0.0.1:8797/healthz >/dev/null 2>&1 && break; sleep 1; done
    curl -fsS http://127.0.0.1:8797/healthz >/dev/null || { echo "test instance did not start; production untouched"; systemctl stop orqestra-live-test; exit 1; }
    # One extra Caddy site, imported by the main Caddyfile; validated before reloading so production keeps running.
    printf '%s {\n\treverse_proxy 127.0.0.1:8797\n}\n' "$TEST_HOST" > "$SITE"
    grep -q 'import /etc/caddy/orqestra-live-test.caddy' /etc/caddy/Caddyfile || { cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-test; printf '\nimport /etc/caddy/orqestra-live-test.caddy\n' >> /etc/caddy/Caddyfile; }
    if ! caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
      echo "Caddy configuration invalid; restoring it"; [ -f /etc/caddy/Caddyfile.before-test ] && cp /etc/caddy/Caddyfile.before-test /etc/caddy/Caddyfile; rm -f "$SITE"; exit 1
    fi
    systemctl reload caddy
    curl -fsS http://127.0.0.1:8787/healthz >/dev/null && echo "production instance still healthy"
    echo "test instance: wss://$TEST_HOST/v1/live (orqestra-live:test-$TAG)"
    ;;
  down)
    systemctl stop orqestra-live-test 2>/dev/null || true
    rm -f "$UNIT"
    systemctl daemon-reload
    if [ -f /etc/caddy/Caddyfile.before-test ]; then cp /etc/caddy/Caddyfile.before-test /etc/caddy/Caddyfile; rm -f /etc/caddy/Caddyfile.before-test; fi
    rm -f "$SITE"
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null && systemctl reload caddy
    curl -fsS http://127.0.0.1:8787/healthz >/dev/null && echo "test instance removed; production instance healthy"
    ;;
  status)
    systemctl --no-pager status orqestra-live-test | head -5 || true
    curl -fsS http://127.0.0.1:8797/healthz && echo " <- test" || echo "test instance not running"
    curl -fsS http://127.0.0.1:8787/healthz && echo " <- production"
    ;;
  *) echo "usage: test-instance.sh up <tag> | down | status"; exit 2 ;;
esac
