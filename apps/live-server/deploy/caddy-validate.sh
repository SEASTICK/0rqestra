#!/bin/bash
# Validates a Caddyfile with caddy.service's environment as systemd defines it now (Environment= and
# EnvironmentFile=), which is what `systemctl reload caddy` gives `caddy reload`. Placeholders such as {$LIVE_HOST}
# then resolve the same way as at the reload. A root shell lacks those variables, and so may the running caddy
# process if the environment file was added after it started; without LIVE_HOST a site address like
# "{$LIVE_HOST} {" reads as an empty global options block. Prints Caddy's own error on failure.
#
#   caddy-validate.sh /etc/caddy/Caddyfile
#
# CADDY_UNIT overrides the unit name (tests). Values are only passed to caddy, never printed. Caddy runs with a
# temporary HOME, so validating as root never writes into caddy's own data directory.
set -euo pipefail
config="${1:?usage: caddy-validate.sh <Caddyfile>}"
unit="${CADDY_UNIT:-caddy}"
caddy_bin="$(command -v caddy)" || { echo "caddy is not installed" >&2; exit 2; }

vars=()
add() { # one KEY=VALUE in systemd's environment-file syntax (comments, blank lines and quotes handled)
  local line="$1" k v
  line="${line#"${line%%[![:space:]]*}"}"
  [[ -z "$line" || "$line" == \#* || "$line" == \;* ]] && return 0
  [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || return 0
  k="${BASH_REMATCH[1]}"; v="${BASH_REMATCH[2]}"
  v="${v%"${v##*[![:space:]]}"}"
  if [[ "$v" =~ ^\"(.*)\"$ ]] || [[ "$v" =~ ^\'(.*)\'$ ]]; then v="${BASH_REMATCH[1]}"; fi
  vars+=("$k=$v")
}

# Environment= first; EnvironmentFile= entries override it, as in systemd.
environment="$(systemctl show -p Environment --value "$unit")" || { echo "cannot read the environment of $unit" >&2; exit 2; }
set -f
for kv in $environment; do add "$kv"; done
set +f
files="$(systemctl show -p EnvironmentFiles --value "$unit")" || { echo "cannot read the environment files of $unit" >&2; exit 2; }
while IFS= read -r entry; do
  [ -n "$entry" ] || continue
  path="${entry%% (ignore_errors=*}"
  if [ -r "$path" ]; then
    while IFS= read -r line || [ -n "$line" ]; do add "$line"; done < "$path"
  elif [[ "$entry" != *"ignore_errors=yes"* ]]; then
    echo "$unit's environment file $path is missing" >&2; exit 2
  fi
done <<< "$files"

home="$(mktemp -d)"
trap 'rm -rf "$home"' EXIT
if out="$(env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin HOME="$home" \
    XDG_CONFIG_HOME="$home/config" XDG_DATA_HOME="$home/data" "${vars[@]}" \
    "$caddy_bin" validate --config "$config" --adapter caddyfile 2>&1)"; then
  exit 0
fi
printf '%s\n' "$out" | grep -v '"level":"info"' | tail -n 5 >&2
exit 1
