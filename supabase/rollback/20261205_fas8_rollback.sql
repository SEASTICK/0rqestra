-- Rollback of the phase 8 database changes (migration multiplayer_coordination, applied to production on 2026-12-05;
-- recorded as version 20261205120000). NOT a migration: run by hand only if phase 8 must be undone.
--
-- Step 1 (removes the write fence "path_reserved"): run supabase/migrations/20261203220000_workspace_sync.sql again.
-- It redefines private.commit_file, private.delete_file and public.sync_rename_file without the reservation check.
-- It is safe to run more than once (verified on PostgreSQL 18 on 2026-12-05).
--
-- Step 2: this file. It removes what phase 8 added. Shared decisions recorded meanwhile are deleted with the table,
-- and the six registry columns lose their values (the tasks themselves stay).

begin;
drop function if exists public.record_shared_decision(uuid, text, text, text, text[], integer);
drop function if exists public.revoke_shared_decision(uuid, text, integer);
drop function if exists public.shared_decision_view(uuid);
drop function if exists private.shared_decision_json(public.shared_decisions);
drop table if exists public.shared_decisions;
drop function if exists private.announce_shared_decision_change();
drop function if exists public.update_shared_task_state(uuid, text, uuid, bigint, jsonb);
drop function if exists private.require_unreserved(uuid, text);
drop function if exists private.path_reserved_by_other(uuid, text);

-- shared_task_json as before phase 8 (supabase/migrations/20261204090000_shared_tasks.sql).
create or replace function private.shared_task_json(t public.shared_tasks, p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'key', t.key, 'title', t.title, 'paths', to_jsonb(t.paths), 'depends_on', to_jsonb(t.depends_on),
    'status', case when t.status = 'claimed' and t.claim_expires_at <= now() then 'expired' else t.status end,
    'owner', case when t.status in ('claimed', 'done') then t.claimed_by_name end,
    'owner_id', case when t.status in ('claimed', 'done') then t.claimed_by end,
    'mine', t.claimed_by = p_uid and t.status in ('claimed', 'done'),
    'run_id', case when t.claimed_by = p_uid then t.claim_run_id end,
    'expires_at', case when t.status = 'claimed' then t.claim_expires_at end,
    'blocked_by', case when t.status in ('open', 'claimed') then private.blocking_dependencies(t.project_id, t.depends_on, t.claimed_by, t.claim_run_id) else '[]'::jsonb end,
    'version', t.version, 'updated_at', t.updated_at);
$$;
revoke all on function private.shared_task_json(public.shared_tasks, uuid) from public, anon, authenticated;

alter table public.shared_tasks
  drop column if exists agent_name, drop column if exists agent_role, drop column if exists goal,
  drop column if exists areas, drop column if exists verification, drop column if exists blockers;
drop function if exists private.one_line(text, integer);
delete from supabase_migrations.schema_migrations where name = 'multiplayer_coordination';
commit;

-- The phase 4–6 migrations applied the same day (workspace_sync, shared_tasks, workspace_admins) are additive and
-- only used by app versions from those phases; they are kept. If they must go too, ask before dropping
-- public.shared_tasks, public.workspace_events, public.workspace_heads and public.project_workspace_admins: the
-- earlier function definitions they replaced are in supabase/migrations/20261203170605_project_workspaces.sql.
