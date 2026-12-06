# Dev: projects without a repository (`projects_without_repo`)

**Status: not needed.** The read-only fingerprint check on 6 December 2026 showed that the change is
already applied in Dev (`wlwspolislzdkdqukdfd`): `shared_projects_repo_both` exists with main's hash, and
the `shared_projects` table hash equals main's, so `repo_owner` and `repo_name` are nullable. Only the
history row `20261201120000 projects_without_repo` is missing from `supabase_migrations.schema_migrations`.
Nothing below should be run. Recording the history row is optional bookkeeping, but it is a write to the
Dev database, so it is Philip's decision (statement under "The change").

The rest of this document is the conditional plan as written before the check.

**Original status: conditional plan. Nothing has been applied.** It applied only if the read-only fingerprint
check confirmed that the change is missing in Dev. It changes the Dev database,
which the standing rule protects, so it needs Philip's explicit approval even then. The Orqestra AI
gateway is still not installed in Dev; this plan contains nothing from the `ai_gateway_*` migrations.

## What is reported and why it matters

Claude in Chrome reported that Dev lacks `20261201120000_projects_without_repo`. The Dev app relies on
it in two places:

- **Start a project together with a friend without choosing a folder.** `start_project_together` is
  called with `p_repo_owner = null` and `p_repo_name = null` (`teams-service.ts`).
- **A shared project without a repository.** The app inserts into `shared_projects` with
  `repo_owner: null, repo_name: null` (`teams-service.ts`).

Without the change, `repo_owner` and `repo_name` are NOT NULL, so both fail in Dev with a not-null
error. Projects that have a repository are not affected.

## How to confirm first (read only)

The migration contains no tables or functions, so the API cannot see it and the dashboard's table list
does not show it. Two checks do:

1. **Fingerprint** (`supabase/tests/schema-fingerprint.sql`, section E of
   [live-server-handover.md](live-server-handover.md)). Locally, a Dev-shaped database without this
   migration differs from one with it in exactly two rows:
   - `constraint | shared_projects.shared_projects_repo_both` is missing;
   - `table | shared_projects` has a different hash, because `repo_owner` and `repo_name` are NOT NULL.

   Any other difference against main (the gateway objects excepted) is a separate finding and is not
   covered here.
2. **Direct check** in the Dev SQL editor:
   ```sql
   select column_name, is_nullable from information_schema.columns
    where table_schema = 'public' and table_name = 'shared_projects' and column_name in ('repo_owner', 'repo_name');
   select conname from pg_constraint where conname = 'shared_projects_repo_both';
   select version from supabase_migrations.schema_migrations where version = '20261201120000';
   ```
   The change is missing if both columns say `NO` and the constraint is absent. The history row alone is
   not enough: the change could have been applied by hand, or recorded without being applied.

If the columns are already nullable and the constraint exists, nothing is changed. At most the history
row is missing, and recording it is a separate, optional step.

## The change (only after confirmation and approval)

The file's four statements, unchanged, in one transaction, in the Dev SQL editor:

```sql
begin;
alter table public.shared_projects alter column repo_owner drop not null;
alter table public.shared_projects alter column repo_name drop not null;
alter table public.shared_projects drop constraint if exists shared_projects_repo_both;
alter table public.shared_projects add constraint shared_projects_repo_both
  check ((repo_owner is null) = (repo_name is null));
commit;
```

Then, if `supabase_migrations.schema_migrations` exists:
`insert into supabase_migrations.schema_migrations (version, name) values ('20261201120000', 'projects_without_repo') on conflict do nothing;`

Effects:

- **Rows:** no existing row is changed. Every existing project has both values, which satisfies the new
  constraint, so adding it cannot fail on old data.
- **Locks:** the statements take a short exclusive lock on `shared_projects` while the constraint
  checks the table, which is small. Running apps may wait a moment; none of them is cut off.
- **Other objects:** no function, policy, grant or other table is touched. `start_project_together`
  already passes the values through, and the RLS policies on `shared_projects` do not look at the repo
  columns.

### Rehearsed locally

On a PostgreSQL 16 database shaped like Dev (all migrations except the gateway and this one), with an
existing project:

- the four statements applied in one transaction, and existing rows were byte-identical before and after;
- afterwards a project without a repository is accepted, one with only half a repository is refused
  by `shared_projects_repo_both`, and one with a full repository is accepted as before;
- afterwards its tables, constraints, functions, policies, triggers and RLS match the fingerprint of main
  without the gateway. Grants were not compared, because that test database lacks Supabase's default
  privileges; the migration has no grant statements.

## Rollback

```sql
begin;
alter table public.shared_projects drop constraint if exists shared_projects_repo_both;
alter table public.shared_projects alter column repo_owner set not null;
alter table public.shared_projects alter column repo_name set not null;
commit;
```

- **With no repo-less projects:** it restores the previous schema. This was rehearsed.
- **Once someone has created a project without a repository:** it fails with "contains null values" and
  rolls back as a whole, so no data is lost. Rehearsed: the constraint was still there afterwards. Such
  projects would then have to be deleted or given a repository first, which is a data decision for
  Philip and not part of this plan.

## Order

1. Section E of the handover: the read-only fingerprint in Dev and Commercial.
2. Claude Code compares the results and reports.
3. If the gap is confirmed: Philip approves (or not) this plan separately from the Commercial plan.
4. Apply, record the history row, run the fingerprint again, and test a repo-less shared project in the
   Dev app.
