# Supabase

Two Supabase projects use these migrations:

| Project | Ref | Gets |
|---|---|---|
| Dev (Orqestra Dev) | `wlwspolislzdkdqukdfd` | every migration except the Orqestra AI gateway |
| Commercial (Orqestra, the customer app) | `pcvfhmoedimxzpvsybkh` | every migration |

The two projects should offer the same projects, shared workspaces, Live Sync, agent work and collaboration.
They differ only where that is intended: AI connections, subscriptions and billing.

## Adding a migration

1. Add the file to `migrations/`.
2. Add it to [`migration-environments.json`](migration-environments.json):
   - `"environments": ["dev", "commercial"]` for something both apps use (the default);
   - only one of them plus a `"reason"`, if it is deliberately for one project.

   `npm test` runs `tools/check-migration-environments.mjs` and fails when a migration is not declared there.
3. Apply it to each project it is for, never to the other. Afterwards run
   [`tests/schema-fingerprint.sql`](tests/schema-fingerprint.sql) in that project and compare it with main's
   fingerprint (`tests/local/fingerprint.sh`). See
   [docs/commercial-database-parity.md](../docs/commercial-database-parity.md) for how that was done on
   6 December 2026.

Database changes in either project need Philip's approval first.
