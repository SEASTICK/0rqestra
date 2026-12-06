#!/bin/bash
# Validates a Caddyfile with the environment of the running caddy service, so that placeholders such as
# {$LIVE_HOST}, which caddy.service gets from its systemd Environment/EnvironmentFile, resolve the same way as
# when Caddy itself loads the file. A root shell does not have those variables, and without them a site address
# like "{$LIVE_HOST} {" reads as an empty global options block. Prints Caddy's own error on failure.
#
#   caddy-validate.sh /etc/caddy/Caddyfile
#
# CADDY_PID overrides the process whose environment is used (tests). The environment is only passed to caddy,
# never printed.
set -euo pipefail
config="${1:?usage: caddy-validate.sh <Caddyfile>}"
caddy_bin="$(command -v caddy)" || { echo "caddy is not installed" >&2; exit 2; }
pid="${CADDY_PID:-$(systemctl show -p MainPID --value caddy 2>/dev/null || true)}"
if [ -n "$pid" ] && [ "$pid" != 0 ] && [ -r "/proc/$pid/environ" ]; then
  mapfile -d '' service_env < "/proc/$pid/environ"
  out="$(env -i "${service_env[@]}" "$caddy_bin" validate --config "$config" --adapter caddyfile 2>&1)" && exit 0
else
  echo "note: caddy is not running, so its environment is unknown; validating with this shell's environment" >&2
  out="$("$caddy_bin" validate --config "$config" --adapter caddyfile 2>&1)" && exit 0
fi
printf '%s\n' "$out" | grep -v '"level":"info"' | tail -n 5 >&2
exit 1
