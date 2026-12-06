#!/usr/bin/env bash
# instance.sh <instance> <steps.cjs>: one app instance with its own HOME, D-Bus session and unlocked keyring
# (the keyring is where Electron's safeStorage keeps the key for the stored session). Runs as the instance's user.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=/dev/null
. "$E2E_ENV_FILE"
export HOME="$E2E_DIR/home-$1"
cd "$here"
exec dbus-run-session -- bash -c 'echo -n e2e | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1; xvfb-run -a -s "-screen 0 1400x900x24" "${E2E_NODE:-node}" drive.cjs "$0" "$1"' "$1" "$2"
