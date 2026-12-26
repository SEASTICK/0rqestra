#!/bin/bash
# One-time (and repeatable) setup of the DEV worker's restricted CI deploy path, and installation of the current Dev worker.
# Run as root on the worker machine, from a reviewed commit of the repository (docs/provning-tva-datorer.md).
# - installs the Dev release installer, the trusted Dev tool, the SSH forced command and the sudoers rule;
# - creates the deploy user orqworker-dev-deploy (no password; sshd forces the command);
# - makes a new key pair, authorizes the public half and prints the private half ONCE, for the GitHub environment
#   worker-dev. Nothing keeps a copy. Running again replaces the key (--keep-key keeps it);
# - installs and starts the current Dev worker (update-dev-worker.sh); --ssh-only leaves the worker as it is.
# It changes nothing of the Commercial worker: its own user, key, files and sshd rule.
set -euo pipefail
umask 022
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd)"
for f in install-dev-release.sh update-dev-worker.sh orqestra-dev-worker-ci orqestra-dev-worker-ssh orqestra-dev-worker-ci.sudoers orqestra-dev-worker-ci-sshd.conf; do
  [ -f "$HERE/$f" ] || { echo "missing $HERE/$f" >&2; exit 2; }
done
step() { echo "== $*"; }

keep_key="" ssh_only=""
for arg in "$@"; do
  case "$arg" in --keep-key) keep_key=1 ;; --ssh-only) ssh_only=1 ;; *) echo "usage: setup-dev-ci.sh [--keep-key] [--ssh-only]" >&2; exit 2 ;; esac
done

if [ -z "$ssh_only" ]; then
  step "current Dev worker"
  bash "$HERE/update-dev-worker.sh"
fi

step "trusted Dev tools"
install -o root -g root -m 755 "$HERE/install-dev-release.sh" /usr/local/sbin/orqestra-install-dev-release
install -o root -g root -m 755 "$HERE/orqestra-dev-worker-ci" /usr/local/sbin/orqestra-dev-worker-ci
install -o root -g root -m 755 "$HERE/orqestra-dev-worker-ssh" /usr/local/bin/orqestra-dev-worker-ssh
install -d -o root -g root -m 700 /var/lib/orqestra-dev-worker-ci
# So that the first "rollback" from GitHub knows which release ran before this installation.
if [ -f /opt/orqestra-worker-dev/previous ]; then install -m 600 /opt/orqestra-worker-dev/previous /var/lib/orqestra-dev-worker-ci/previous; fi

step "sudoers"
visudo -c -q -f "$HERE/orqestra-dev-worker-ci.sudoers" || { echo "sudoers rule did not validate; nothing installed" >&2; exit 1; }
install -o root -g root -m 440 "$HERE/orqestra-dev-worker-ci.sudoers" /etc/sudoers.d/orqestra-dev-worker-ci

step "deploy user"
user=orqworker-dev-deploy
home=/var/lib/$user
id "$user" >/dev/null 2>&1 || useradd --system --user-group --create-home --home-dir "$home" --shell /bin/bash "$user"
passwd -l "$user" >/dev/null
install -d -o root -g root -m 755 "$home/.ssh"

step "sshd"
conf=/etc/ssh/sshd_config.d/53-orqestra-dev-worker-ci.conf
install -o root -g root -m 644 "$HERE/orqestra-dev-worker-ci-sshd.conf" "$conf"
if ! sshd -t; then rm -f "$conf"; echo "sshd configuration did not validate; removed" >&2; exit 1; fi
systemctl reload ssh 2>/dev/null || systemctl reload sshd
if sshd -T 2>/dev/null | grep -qiE '^(allowusers|allowgroups) '; then
  echo "NOTE: sshd only lets listed users or groups in. Add $user (and keep those already listed) before the first deploy." >&2
fi

step "key"
if [ -n "$keep_key" ] && [ -f "$home/.ssh/authorized_keys" ]; then
  echo "key kept"
else
  keys="$(mktemp -d /dev/shm/orq-key.XXXXXX)"
  trap 'rm -rf -- "$keys"' EXIT
  ssh-keygen -q -t ed25519 -N '' -C worker-dev-deploy -f "$keys/key"
  printf 'restrict,command="/usr/local/bin/orqestra-dev-worker-ssh" %s\n' "$(cat "$keys/key.pub")" > "$home/.ssh/authorized_keys"
  chmod 644 "$home/.ssh/authorized_keys"
  echo
  echo "GitHub secret DEV_WORKER_DEPLOY_KEY (environment worker-dev). Copy it there and nowhere else, never into a chat:"
  cat "$keys/key"
fi
echo
echo "GitHub secret DEV_WORKER_KNOWN_HOSTS (environment worker-dev):"
echo "161.35.194.152 $(cut -d' ' -f1-2 /etc/ssh/ssh_host_ed25519_key.pub)"
