# Commercial database parity: findings and migration plan

**Status: applied to Commercial on 6 December 2026 and verified.** Philip approved the plan (PR #73). Claude
in Chrome ran the four migrations in the Commercial project (`pcvfhmoedimxzpvsybkh`). Commercial now
matches main exactly (see "Result after the migration"). The Dev project (`wlwspolislzdkdqukdfd`) was not
touched, and neither was its migration history.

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

## Result after the migration (6 December 2026)

- **How it ran:** Claude in Chrome ran the four files in order, each once and in its own transaction, then
  recorded the four history rows. All four applied without errors.
- **Fingerprint: identical to main.** The new export has 741 objects. All 740 objects of main are present
  with main's hashes, including tables, constraints, RLS, policies, function bodies with their comments,
  grants and triggers. The one extra row is Supabase's own `realtime.subscription.tr_check_filters`.
- **Against the state before:** nothing was removed. The only changed objects are the five shared
  functions, which are now main's versions (`check_workspace_ticket`, `commit_workspace_file`,
  `delete_workspace_file`, `set_project_workspace`, `set_project_workspace_status`).
- **Gateway and billing unchanged:** all 104 gateway and billing objects have the same hashes before and
  after. No cap, plan or budget was touched; the global 5 USD cap stands.
- **RLS:** enabled on all five new tables (`workspace_events`, `workspace_heads`, `shared_tasks`,
  `project_workspace_admins`, `shared_decisions`).
- **History:** 30 rows, the same 30 migrations as main.
- **API:** the read-only probe (`supabase/tests/live-api-probe.py`), run again from Claude Code, finds every
  table, column and RPC of all 30 migrations ("all present"). Before the migration it found the expected 24
  missing.
- **Not yet tested:** the collaboration features in the customer app with two real users (shared tasks,
  workspace sync, decisions). That is part of the two-user test before the joint release.
- **Process note:** the renewed fingerprint before the migration (step 1) was not handed to Claude Code
  before the files were applied. The fingerprint afterwards shows Commercial had not changed in between:
  its only changes are the expected ones.

**Dev and Commercial now** differ only by the three `ai_gateway_*` migrations, which are Commercial only.
Dev's functions lack their comment lines, which does not change behaviour.

## Keeping the projects in step

[`supabase/migration-environments.json`](../supabase/migration-environments.json) lists every migration and
the projects it is for. A migration is for both Dev and Commercial unless the file says otherwise, and then
it must give a reason. `tools/check-migration-environments.mjs` checks this as part of `npm test`, so CI fails
when a new migration is not declared, names an unknown project, lacks a reason, or a listed file is gone.
Today the only single-project migrations are the three gateway ones.

The check covers what the repository declares. It cannot see the live projects, because CI has no access to
them. After applying migrations to a project, run the fingerprint there and compare it with main, as above.

## Results of the read-only check before the migration (6 December 2026)

Claude in Chrome ran [`schema-fingerprint.sql`](../supabase/tests/schema-fingerprint.sql), the migration
history query and a query for 12 function definitions in both projects' SQL editors, and exported CSV
files. Philip checked the files for secrets before handing them over. They were compared row by row with
the fingerprints of the local rehearsal (`supabase/tests/local/fingerprint.sh`).

**Commercial (595 objects): exactly the rehearsed "Commercial today" state.**

- Against the local "all migrations except the four" database, every one of the 594 objects is present with
  the same hash: tables, columns, constraints, RLS, policies, function bodies, grants and triggers. The one
  extra row is `realtime.subscription.tr_check_filters`, a trigger Supabase itself manages.
- Against main, the differences are the 146 objects of the four missing migrations plus the five shared
  functions in their older versions (`check_workspace_ticket`, `commit_workspace_file`,
  `delete_workspace_file`, `set_project_workspace`, `set_project_workspace_status`). Nothing else.
- History: 26 rows, every migration on main except `workspace_sync`, `shared_tasks`, `workspace_admins` and
  `multiplayer_coordination`. `projects_without_repo` is present.
- So the go/no-go in step 1 is **go**: the plan applies to exactly the state it was rehearsed on.

**Dev (637 objects): main without the gateway, with comments stripped from 18 functions.**

- Missing against main: exactly the 104 gateway objects (7 tables with their constraints, policies and
  grants, and 15 functions). Intended.
- Extra: the same Supabase-managed realtime trigger.
- 18 functions have a different hash. For every one of them, the hash equals main's body with its
  comment-only lines removed, with the same SECURITY DEFINER and `search_path`. The 12 that Claude in Chrome
  listed were also compared line by line from their exported definitions. They behave exactly like main;
  the comments were lost when the migrations were applied to Dev. No action.
- `projects_without_repo` is applied (the constraint and the table hash match main), but its history row
  is missing: 26 rows, the gateway three absent, as intended.

**Why Chrome saw 12 differing functions:** they exist in both projects, with comments in Commercial and
without in Dev. They are the same code. The other six of the 18 do not exist in Commercial yet.

## Findings (before the fingerprint check)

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

Reported by Claude in Chrome before the fingerprint check. The fingerprint has since settled both points
(see the results above): the gateway is absent as intended, and `projects_without_repo` is applied.

- **`ai_gateway_*` missing: intended.** [orqestra-ai.md](orqestra-ai.md) says the Dev project "does not
  have the gateway migration and must not get it". No action.
- **`projects_without_repo` missing: not a gap after all.** The fingerprint shows the change is applied in Dev; only the history row is missing. What follows was written before that was known. The Dev app creates
  shared projects without a repository (`teams-service.ts`, `start_project_together` with null repo and
  the insert into `shared_projects`). If `repo_owner` and `repo_name` are still NOT NULL in Dev, those
  calls fail there. Fixing it changes the Dev database, which the standing rule forbids. It needs a
  separate, explicit decision from Philip. If he decides to fix it, the change is the file's four
  statements: two `drop not null` and a constraint that needs both or neither. Existing rows already
  satisfy them, because every existing row has both values. First confirm with the fingerprint, or with
  `select is_nullable from information_schema.columns where table_name = 'shared_projects' and column_name in ('repo_owner','repo_name')`,
  that it really is missing. The report could come from migration history only, if the change was applied
  by hand.

## Migration plan for Commercial (approved and applied 6 December 2026)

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

   This was done on 6 December 2026 and gave **go**. Run the fingerprint once more right before applying,
   to make sure nothing changed in between; it must still match the 6 December result.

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

- No Dev change. Dev needs no schema change (see the results above). Recording Dev's missing `projects_without_repo` history row would be a write to Dev, and is left to Philip: [dev-projects-without-repo-plan.md](dev-projects-without-repo-plan.md).
- No billing, gateway, cap or budget change in Commercial. The global 5 USD cap is untouched.
- No Edge Function deploys. None of the four migrations needs one.
- Future migrations: declared in `supabase/migration-environments.json` and checked in CI (see "Keeping the projects in step").
