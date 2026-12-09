#!/bin/sh
# Retired. This used to be the forced command of a root deploy key: it unpacked the uploaded bundle and
# ran the bundle's own deploy.sh as root, so whoever held the key could run any code as root.
# setup-environments.sh installs this refusing shim in its place (/usr/local/bin/orqestra-live-deploy),
# which disables an old root key that still points here. Deploys now go through the deploy users
# orqdeploy-dev / orqdeploy-commercial and /usr/local/sbin/orqestra-live-deploy; see deploy/README.md.
echo "refused: this deploy path is retired; use the orqdeploy-<env> users (apps/live-server/deploy/README.md)" >&2
exit 2
