#!/bin/bash
# Expected schema fingerprints for comparing a live project with main (docs/commercial-database-parity.md).
# Builds two local databases with the Supabase stand-in plus Supabase's default privileges: every migration
# ("main"), and every migration except those named in SKIP ("before"). Prints both fingerprints to OUT_DIR.
#   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 OUT_DIR=/tmp/fp \
#   SKIP="20261203220000_workspace_sync.sql 20261204090000_shared_tasks.sql 20261204120000_workspace_admins.sql 20261205120000_multiplayer_coordination.sql" \
#     bash supabase/tests/local/fingerprint.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
PSQL="${PG_BIN:+$PG_BIN/}psql -h localhost -p ${PG_PORT:-5432} -U postgres -v ON_ERROR_STOP=1 -q"
OUT_DIR="${OUT_DIR:?set OUT_DIR}"
mkdir -p "$OUT_DIR"
build() { # build <db> <skip list>
  $PSQL -d postgres -c "drop database if exists $1" -c "create database $1" >/dev/null
  $PSQL -d "$1" -f "$ROOT/supabase/tests/local/stub.sql" >/dev/null 2>&1
  $PSQL -d "$1" -c "grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;" >/dev/null
  for f in "$ROOT"/supabase/migrations/*.sql; do
    case " $2 " in *" $(basename "$f") "*) continue ;; esac
    $PSQL -d "$1" -f "$f" >/dev/null 2>&1
  done
  $PSQL -d "$1" -At -F '|' -f "$ROOT/supabase/tests/schema-fingerprint.sql"
}
build orq_fp_main "" > "$OUT_DIR/fingerprint-main.txt"
build orq_fp_before "${SKIP:-}" > "$OUT_DIR/fingerprint-before.txt"
$PSQL -d postgres -c "drop database orq_fp_main" -c "drop database orq_fp_before" >/dev/null
wc -l "$OUT_DIR"/fingerprint-*.txt
