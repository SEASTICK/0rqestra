# Commercial database parity: findings and migration plan

**Status: plan only. Nothing has been applied.** Applying it changes the Commercial Supabase project
(`pcvfhmoedimxzpvsybkh`) and needs Philip's approval first. The Dev project (`wlwspolislzdkdqukdfd`) is not
touched by this plan.

Goal: Dev and Commercial offer the same project handling, shared workspaces, Live Sync, agent work and
human collaboration. They differ only where that is intended: AI connections, subscription tools and
commercial billing (the Orqestra AI gateway exists in Commercial only, see [orqestra-ai.md](orqestra-ai.md)).

## How this was checked

Table names in the Supabase dashboard are not enough, so the projects were compared against main's 30
migrations in three ways. None of them can write:

1. **Live API probe (Commercial).** Every table, every column a migration adds and every public RPC from
   main was requested through PostgREST with the public publishable key, using GET only. PostgREST runs
   GET in a read-only transaction. RPCs were called with their exact parameter names from the latest
   definition on main, because PostgREST cannot find a function with parameters otherwise. A function
   that exists answers "permission denied" or a type error; a missing one answers `PGRST202`. A missing
   table answers `PGRST205`. The Dev project could not be probed from the cloud container, whose network
   policy blocks it.
2. **Local rehearsal.** A local PostgreSQL 16 with the Supabase stand-in (`supabase/tests/local/stub.sql`)
   plus Supabase's default privileges was built in two shapes: all 30 migrations ("main"), and all except
   the four missing ones ("Commercial today"). The plan was then applied to the second shape.
3. **Schema fingerprint.** [`supabase/tests/schema-fingerprint.sql`](../supabase/tests/schema-fingerprint.sql)
   is a read-only catalog query that hashes, for `public` and `private`:
   - every table's columns, types and NOT NULL;
   - RLS on/off;
   - constraints and policies, including roles;
   - function bodies, SECURITY DEFINER and settings;
   - execute grants for anon and authenticated, and table grants;
   - triggers.

   It reads no data rows. Running it in each project's SQL editor and comparing with main's values covers
   what the API cannot see: constraints, function bodies, private functions, grants and migration history.

## Findings

### Commercial

The API probe matches Claude in Chrome's report and pins down the cutoff:

| Migration on main | In Commercial | Evidence |
|---|---|---|
| 20261118 … 20261203170605 (teams, friends, chat, invites, checklist, roles, avatars, project trees, task registry, project workspaces) | **present** | all tables, added columns and public RPCs answer |
| 20261203220000 `workspace_sync` | **missing** | `workspace_events` and `workspace_heads` do not exist; `sync_put_file`, `sync_delete_file`, `sync_rename_file`, `append_work_event` and `workspace_changes` do not exist |
| 20261203230000 / 20261204100000 / 20261205090000 `ai_gateway_*` | present | tables and gateway RPCs answer (intended: Commercial only) |
| 20261204090000 `shared_tasks` | **missing** | no `shared_tasks`; none of its 7 RPCs exist |
| 20261204120000 `workspace_admins` | **missing** | no `project_workspace_admins`; no `set_workspace_admin`. `check_workspace_ticket`, `set_project_workspace` and `set_project_workspace_status` exist, but most likely in their older versions (the signatures are the same, so only the fingerprint can tell) |
| 20261205120000 `multiplayer_coordination` | **missing** | no `shared_decisions`, no `shared_tasks.agent_name`, no `record_shared_decision`, `revoke_shared_decision`, `shared_decision_view` or `update_shared_task_state` |

The API cannot see four things, so the fingerprint must confirm them:

- `projects_without_repo`, which is only a NOT NULL and constraint change;
- `teams_fk_indexes`, `teams_presence`, `teams_membership_changes` and `friends_presence`, which contain only indexes and private functions or triggers;
- `lock_rls_auto_enable`;
- whether the five shared functions are the old or the new versions.

**Effect today:** the customer app already calls these functions with no flavour check, so in Commercial
the following fail:

- automatic workspace sync and the work log (`managed-workspace.ts`, `teams-service.ts`);
- shared tasks and claims (`shared-tasks.ts`);
- workspace administrators.

This is the main gap against the goal.

### Dev

Reported by Claude in Chrome. This could not be verified from here because the network blocks the Dev
project.

- **`ai_gateway_*` missing: intended.** [orqestra-ai.md](orqestra-ai.md) says the Dev project "does not
  have the gateway migration and must not get it". No action.
- **`projects_without_repo` missing: a real gap, but out of scope for this plan.** The Dev app creates
  shared projects without a repository (`teams-service.ts`, `start_project_together` with null repo and
  the insert into `shared_projects`). If `repo_owner` and `repo_name` are still NOT NULL in Dev, those
  calls fail there. Fixing it changes the Dev database, which the standing rule forbids. It needs a
  separate, explicit decision from Philip. If he decides to fix it, the change is the file's four
  statements: two `drop not null` and a constraint that needs both or neither. Existing rows already
  satisfy them, because every existing row has both values. First confirm with the fingerprint, or with
  `select is_nullable from information_schema.columns where table_name = 'shared_projects' and column_name in ('repo_owner','repo_name')`,
  that it really is missing. The report could come from migration history only, if the change was applied
  by hand.

## Migration plan for Commercial (awaiting approval)

### What changes

The four files are applied **unchanged from main, in timestamp order**:

1. `20261203220000_workspace_sync.sql`
2. `20261204090000_shared_tasks.sql`
3. `20261204120000_workspace_admins.sql`
4. `20261205120000_multiplayer_coordination.sql`

They create five new, empty tables (with RLS, policies, triggers and narrow grants), 37 new functions
and their grants, and new versions of five existing functions:

- `commit_workspace_file` and `delete_workspace_file` now write the change log and respect file reservations;
- `check_workspace_ticket` also returns the admin flag;
- `set_project_workspace` and `set_project_workspace_status` now let workspace admins configure.

No existing row is inserted, updated or deleted while they run. All data changes are inside function
bodies, and the only `alter table` targets the new `shared_tasks`. The gateway, billing, caps and budgets
are not touched.

Order matters. `multiplayer_coordination` redefines functions from `workspace_sync`, so running
`workspace_sync` again later would silently put back older function bodies (seen in the rehearsal). Each
file runs once, in this order, and is never repeated.

### Rehearsed locally

On the "Commercial today" shape:

- all four files applied without errors, each in one transaction;
- the fingerprint afterwards was **identical to main's** (740 objects), and so was a full `pg_dump --schema-only` of `public` and `private`;
- existing rows were byte-identical before and after;
- the local feature tests against the migrated database pass: `workspace-sync` 12/12, `workspace-admins` 6/6, `project-workspaces` 17/17, `task-registry` 47/47, and `shared-tasks.pg` plus `multiplayer.pg` 12/12;
- the rollback below returned the fingerprint to exactly the pre-migration state, and re-applying the four files after a rollback gave main's fingerprint again.

### Steps

Run by Claude in Chrome in the Commercial project's SQL editor, with Philip watching, after his approval.

1. **Before.**
   - Confirm that Commercial has a recent automatic backup (Database → Backups). Do not buy point-in-time recovery or add-ons.
   - Run `supabase/tests/schema-fingerprint.sql` and the commented migration-history query in it.
   - Hand the output to Claude Code. Claude Code compares it with main's expected values and with the expected "Commercial today" values, which are generated by the local rehearsal.

   **Go/no-go:** go only if every difference from main is one of the four migrations' objects or one of the five older function versions. Any other difference (for example `projects_without_repo` also missing, or a hand-edited function) stops the plan for a revised one.
2. **Apply.** Paste each file in full, in the order above, one per run, wrapped in `begin; … commit;`. Stop at the first error; the open transaction rolls back by itself. The files use only what the Commercial project already has (schemas `public`, `private`, `realtime.send`, `auth.uid()`).
3. **Record history**, only if `supabase_migrations.schema_migrations` exists. Insert the four versions with their names, so that a later `supabase db push` does not try to apply them again:
   ```sql
   insert into supabase_migrations.schema_migrations (version, name) values
     ('20261203220000','workspace_sync'), ('20261204090000','shared_tasks'),
     ('20261204120000','workspace_admins'), ('20261205120000','multiplayer_coordination')
   on conflict do nothing;
   ```
4. **Verify.**
   - Run the fingerprint again and compare it with main's values; it should be equal apart from objects Supabase itself manages.
   - Rerun the read-only API probe; all objects should answer.
   - Confirm in the dashboard that the five new tables show RLS enabled.
   - Sign in with the existing Commercial test account and check in the customer app that shared tasks and workspace sync stop failing. This step is read-mostly and costs no AI credits.
5. **Restore if needed.** [`supabase/rollback/20261206_commercial_parity_rollback.sql`](../supabase/rollback/20261206_commercial_parity_rollback.sql)
   is one transaction. It drops only the objects the four files created and puts back the previous five
   functions with their grants, generated from the pre-migration schema. It loses rows written to the new
   tables after the migration; `workspace_files` is kept. Then delete the four history rows.

### Not covered by this plan

- No Dev change. The Dev `projects_without_repo` gap has its own conditional plan: [dev-projects-without-repo-plan.md](dev-projects-without-repo-plan.md).
- No billing, gateway, cap or budget change in Commercial. The global 5 USD cap is untouched.
- No Edge Function deploys. None of the four migrations needs one.
- Future migrations: until both projects are migrated from the same list, each new migration should say whether it is for both projects, or only one, and why. CI cannot check this, because it has no access to either project.
