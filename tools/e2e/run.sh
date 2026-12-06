#!/usr/bin/env bash
# run.sh <prepare|launch|seed|pair|scenario>: runs one phase of the two-user test with both app instances.
# Must run as root (it switches to the two test users and cuts user B's network with iptables).
# Settings come from the environment (see tools/e2e/README.md):
#   E2E_DIR       work folder (user-data folders, logs, hand-off files)       required
#   E2E_APP       the built app folder (apps/desktop after npm run build)      required
#   E2E_ELECTRON  the Electron binary                                           required
#   E2E_USER_A    operating-system user for instance A                         required
#   E2E_USER_B    operating-system user for instance B (its network is cut)    required
#   E2E_CUT       iptables match for B's network cut, default "-p tcp --dport 443"
#   E2E_NODE, E2E_PROXY, E2E_CA, STEP_TIMEOUT, MAINLOG                         optional
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
phase="${1:?usage: run.sh <prepare|launch|seed|pair|scenario>}"
: "${E2E_DIR:?}" "${E2E_APP:?}" "${E2E_ELECTRON:?}" "${E2E_USER_A:?}" "${E2E_USER_B:?}"
cut_match="${E2E_CUT:--p tcp --dport 443}"
env_file="$E2E_DIR/env.sh"

if [ "$phase" = prepare ]; then
  mkdir -p "$E2E_DIR"/{sync,out,state,creds,ud/a,ud/b,home-a,home-b}
  chmod 755 "$E2E_DIR" "$E2E_DIR/creds" "$E2E_DIR/ud"
  chmod 777 "$E2E_DIR/sync" "$E2E_DIR/out" "$E2E_DIR/state"
  # Behind a TLS-inspecting proxy Chromium needs the proxy's CA in the instance's NSS store (not on GitHub's runners).
  if [ -n "${E2E_CA:-}" ]; then
    split_dir="$(mktemp -d)"
    awk -v d="$split_dir" '/BEGIN CERTIFICATE/{n++} n{print > (d "/" n ".pem")}' "$E2E_CA"
    for inst in a b; do
      mkdir -p "$E2E_DIR/home-$inst/.pki/nssdb"
      certutil -N -d "sql:$E2E_DIR/home-$inst/.pki/nssdb" --empty-password 2>/dev/null || true
      for pem in "$split_dir"/*.pem; do
        certutil -A -d "sql:$E2E_DIR/home-$inst/.pki/nssdb" -n "e2e-ca-$(basename "$pem" .pem)" -t "C,," -i "$pem"
      done
    done
    rm -rf "$split_dir"
  fi
  chown -R "$E2E_USER_A" "$E2E_DIR/ud/a" "$E2E_DIR/home-a"
  chown -R "$E2E_USER_B" "$E2E_DIR/ud/b" "$E2E_DIR/home-b"
  chmod 700 "$E2E_DIR/ud/a" "$E2E_DIR/home-a" "$E2E_DIR/ud/b" "$E2E_DIR/home-b"
  for inst in a b; do
    user_var="E2E_USER_${inst^^}"
    # The launch check runs without accounts; the sign-in step reports missing credentials itself.
    [ -f "$E2E_DIR/creds/$inst.json" ] || continue
    chown "${!user_var}" "$E2E_DIR/creds/$inst.json"
    chmod 600 "$E2E_DIR/creds/$inst.json"
  done
  [ -f "$E2E_DIR/run-id" ] || date -u +%m%d-%H%M > "$E2E_DIR/run-id"
  chmod 644 "$E2E_DIR/run-id"
  {
    for v in E2E_DIR E2E_APP E2E_ELECTRON E2E_NODE E2E_PROXY E2E_CA STEP_TIMEOUT MAINLOG; do
      [ -n "${!v:-}" ] && printf 'export %s=%q\n' "$v" "${!v}"
    done
  } > "$env_file"
  chmod 644 "$env_file"
  echo "prepared $E2E_DIR (run $(cat "$E2E_DIR/run-id"))"
  exit 0
fi

case "$phase" in
  launch) steps_a=steps/launch.cjs; steps_b=steps/launch.cjs ;;
  seed) steps_a=steps/seed.cjs; steps_b=steps/seed.cjs ;;
  pair) steps_a=steps/pair-a.cjs; steps_b=steps/pair-b.cjs ;;
  scenario) steps_a=steps/scenario-a.cjs; steps_b=steps/scenario-b.cjs ;;
  *) echo "unknown phase $phase"; exit 2 ;;
esac

rm -f "$E2E_DIR"/sync/*

# Cuts and restores B's network when the scenario asks for it (files cut / restore in the sync folder).
cut_rule() { iptables "$1" OUTPUT -m owner --uid-owner "$E2E_USER_B" $cut_match -j REJECT --reject-with tcp-reset; }
cut_rule6() { ip6tables "$1" OUTPUT -m owner --uid-owner "$E2E_USER_B" $cut_match -j REJECT --reject-with tcp-reset 2>/dev/null || true; }
watch_network() {
  local s="$E2E_DIR/sync"
  while [ ! -f "$s/stop-watch" ]; do
    if [ -f "$s/cut" ] && [ ! -f "$s/cut.done" ]; then cut_rule -I; cut_rule6 -I; touch "$s/cut.done"; chmod 666 "$s/cut.done"; fi
    if [ -f "$s/restore" ] && [ ! -f "$s/restore.done" ]; then cut_rule -D; cut_rule6 -D; touch "$s/restore.done"; chmod 666 "$s/restore.done"; fi
    sleep 0.5
  done
  while cut_rule -D 2>/dev/null; do :; done
  cut_rule6 -D
}

one() { # one <instance> <user> <steps>
  su "$2" -s /bin/bash -c "E2E_ENV_FILE='$env_file' '$here/instance.sh' '$1' '$here/$3'" > "$E2E_DIR/out/$phase-$1.log" 2>&1
}

watch_network &
watcher=$!
one a "$E2E_USER_A" "$steps_a" &
pid_a=$!
sleep 2
one b "$E2E_USER_B" "$steps_b" &
pid_b=$!
wait "$pid_a" || true
wait "$pid_b" || true
touch "$E2E_DIR/sync/stop-watch"
wait "$watcher" || true
for inst in a b; do
  log="$E2E_DIR/out/$phase-$inst.log"
  if grep -q -E '^\[(a|b)\] CHECK' "$log" 2>/dev/null; then
    grep -h -E '^\[(a|b)\] (CHECK|STEP ERROR|HARD TIMEOUT)' "$log" || true
  else
    # The instance never got to its checks: show why (the app's own output is in the log only with MAINLOG=1).
    echo "instance $inst reported no checks; the end of its log:"
    tail -n 25 "$log" 2>/dev/null | sed "s/^/  [$inst] /"
  fi
done
