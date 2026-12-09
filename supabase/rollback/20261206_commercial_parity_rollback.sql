-- Rollback of the four Commercial parity migrations (docs/commercial-database-parity.md). NOT a migration: run by hand only
-- if the Commercial parity migration must be undone. Generated from the pre-migration schema and tested locally
-- (after it, the schema fingerprint equals the one before the migration). Run as one transaction.
-- It drops only objects those migrations created. Rows written to them after the migration (shared tasks, decisions,
-- workspace change log, workspace admins) are lost by a rollback; files in workspace_files are kept.
begin;
drop table if exists public.shared_decisions cascade;
drop table if exists public.project_workspace_admins cascade;
drop table if exists public.shared_tasks cascade;
drop table if exists public.workspace_events cascade;
drop table if exists public.workspace_heads cascade;
drop function if exists private.announce_shared_decision_change();
drop function if exists private.announce_shared_task_change();
drop function if exists private.append_workspace_event(p_project_id uuid, p_op_id uuid, p_kind text, p_path text, p_from text, p_sha256 text, p_base text, p_size bigint, p_info jsonb);
drop function if exists private.blocking_dependencies(p_project_id uuid, p_depends_on text[], p_uid uuid, p_run_id text);
drop function if exists private.can_configure_workspace(p_project_id uuid);
drop function if exists private.commit_file(p_project_id uuid, p_op_id uuid, p_path text, p_base text, p_sha256 text);
drop function if exists private.delete_file(p_project_id uuid, p_op_id uuid, p_path text, p_base text);
drop function if exists private.is_line(v jsonb, n integer, optional boolean);
drop function if exists private.is_short_id(v jsonb);
drop function if exists private.is_syncable_path(p text);
drop function if exists private.is_task_key(p text);
drop function if exists private.one_line(p text, n integer);
drop function if exists private.path_reserved_by_other(p_project_id uuid, p_path text);
drop function if exists private.project_role(p_project_id uuid);
drop function if exists private.require_project_editor(p_project_id uuid);
drop function if exists private.require_unreserved(p_project_id uuid, p_path text);
drop function if exists private.shared_decision_json(d shared_decisions);
drop function if exists private.shared_task_json(t shared_tasks, p_uid uuid);
drop function if exists private.work_info_ok(p_kind text, i jsonb);
drop function if exists private.workspace_op(p_project_id uuid, p_op_id uuid);
drop function if exists public.append_work_event(p_project_id uuid, p_op_id uuid, p_kind text, p_info jsonb);
drop function if exists public.claim_shared_task(p_project_id uuid, p_key text, p_run_id text, p_ttl_seconds integer);
drop function if exists public.finish_task_claim(p_project_id uuid, p_key text, p_claim_token uuid, p_outcome text);
drop function if exists public.publish_shared_tasks(p_project_id uuid, p_tasks jsonb);
drop function if exists public.record_shared_decision(p_project_id uuid, p_key text, p_topic text, p_answer text, p_task_keys text[], p_base_version integer);
drop function if exists public.renew_task_claim(p_project_id uuid, p_key text, p_claim_token uuid, p_ttl_seconds integer);
drop function if exists public.resume_task_claim(p_project_id uuid, p_key text, p_claim_token uuid, p_ttl_seconds integer);
drop function if exists public.revoke_shared_decision(p_project_id uuid, p_key text, p_version integer);
drop function if exists public.set_workspace_admin(p_project_id uuid, p_user_id uuid, p_allowed boolean);
drop function if exists public.shared_decision_view(p_project_id uuid);
drop function if exists public.shared_task_view(p_project_id uuid);
drop function if exists public.sync_delete_file(p_project_id uuid, p_op_id uuid, p_path text, p_base text);
drop function if exists public.sync_put_file(p_project_id uuid, p_op_id uuid, p_path text, p_base text, p_sha256 text);
drop function if exists public.sync_rename_file(p_project_id uuid, p_op_id uuid, p_from text, p_to text, p_base text);
drop function if exists public.update_shared_task_state(p_project_id uuid, p_key text, p_claim_token uuid, p_base_version bigint, p_state jsonb);
drop function if exists public.withdraw_shared_tasks(p_project_id uuid, p_keys text[]);
drop function if exists public.workspace_changes(p_project_id uuid, p_since bigint, p_limit integer);
-- previous version of public.check_workspace_ticket(p_ticket text, p_audience text, p_project_id uuid)
drop function if exists public.check_workspace_ticket(p_ticket text, p_audience text, p_project_id uuid);
CREATE OR REPLACE FUNCTION public.check_workspace_ticket(p_ticket text, p_audience text, p_project_id uuid)
 RETURNS TABLE(user_id uuid, role text, expires_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select t.user_id, m.role, t.expires_at
  from public.workspace_tickets t
  join public.shared_projects p on p.id = t.project_id
  join public.team_members m on m.team_id = p.team_id and m.user_id = t.user_id
  join public.project_workspaces w on w.project_id = t.project_id and w.status <> 'disabled' and w.endpoint = t.audience
  where p_ticket ~ '^[0-9a-f]{64}$'
    and t.token_hash = sha256(convert_to(p_ticket, 'UTF8'))
    and t.audience = rtrim(p_audience, '/')
    and t.project_id = p_project_id
    and t.expires_at > now()
    and not exists (select 1 from public.project_workspace_revocations r where r.project_id = t.project_id and r.user_id = t.user_id);
$function$;
revoke all on function public.check_workspace_ticket(p_ticket text, p_audience text, p_project_id uuid) from public;
revoke all on function public.check_workspace_ticket(p_ticket text, p_audience text, p_project_id uuid) from anon;
revoke all on function public.check_workspace_ticket(p_ticket text, p_audience text, p_project_id uuid) from authenticated;
grant execute on function public.check_workspace_ticket(p_ticket text, p_audience text, p_project_id uuid) to anon;
grant execute on function public.check_workspace_ticket(p_ticket text, p_audience text, p_project_id uuid) to authenticated;
grant execute on function public.check_workspace_ticket(p_ticket text, p_audience text, p_project_id uuid) to service_role;
-- previous version of public.set_project_workspace_status(p_project_id uuid, p_status text, p_error text)
drop function if exists public.set_project_workspace_status(p_project_id uuid, p_status text, p_error text);
CREATE OR REPLACE FUNCTION public.set_project_workspace_status(p_project_id uuid, p_status text, p_error text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_team uuid;
begin
  select p.team_id into v_team from public.shared_projects p where p.id = p_project_id;
  if v_team is null or not private.is_team_owner(v_team) then
    raise exception 'not_team_owner' using errcode = '42501';
  end if;
  if p_status not in ('provisioning', 'ready', 'failed', 'disabled') then
    raise exception 'bad_workspace_status' using errcode = '22023';
  end if;
  update public.project_workspaces set status = p_status, last_error = left(p_error, 500), updated_at = now() where project_id = p_project_id;
  return found;
end;
$function$;
revoke all on function public.set_project_workspace_status(p_project_id uuid, p_status text, p_error text) from public;
revoke all on function public.set_project_workspace_status(p_project_id uuid, p_status text, p_error text) from anon;
revoke all on function public.set_project_workspace_status(p_project_id uuid, p_status text, p_error text) from authenticated;
grant execute on function public.set_project_workspace_status(p_project_id uuid, p_status text, p_error text) to authenticated;
grant execute on function public.set_project_workspace_status(p_project_id uuid, p_status text, p_error text) to service_role;
-- previous version of public.set_project_workspace(p_project_id uuid, p_kind text, p_endpoint text, p_quota_bytes bigint, p_retention_days integer, p_cleanup_at_percent integer)
drop function if exists public.set_project_workspace(p_project_id uuid, p_kind text, p_endpoint text, p_quota_bytes bigint, p_retention_days integer, p_cleanup_at_percent integer);
CREATE OR REPLACE FUNCTION public.set_project_workspace(p_project_id uuid, p_kind text, p_endpoint text DEFAULT NULL::text, p_quota_bytes bigint DEFAULT NULL::bigint, p_retention_days integer DEFAULT NULL::integer, p_cleanup_at_percent integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_team uuid;
  v_endpoint text := case when p_kind = 'remote' then rtrim(p_endpoint, '/') end;
  v_row public.project_workspaces%rowtype;
begin
  select p.team_id into v_team from public.shared_projects p where p.id = p_project_id;
  if v_team is null or not private.is_team_owner(v_team) then
    raise exception 'not_team_owner' using errcode = '42501';
  end if;
  if p_kind not in ('managed', 'remote') then
    raise exception 'bad_workspace_kind' using errcode = '22023';
  end if;
  insert into public.project_workspaces as w (project_id, kind, endpoint, quota_bytes, retention_days, cleanup_at_percent, status, created_by)
    values (p_project_id, p_kind, v_endpoint, coalesce(p_quota_bytes, 1073741824), coalesce(p_retention_days, 30), coalesce(p_cleanup_at_percent, 80),
      case when p_kind = 'managed' then 'ready' else 'provisioning' end, auth.uid())
  on conflict (project_id) do update set
    kind = excluded.kind,
    endpoint = excluded.endpoint,
    quota_bytes = coalesce(p_quota_bytes, w.quota_bytes),
    retention_days = coalesce(p_retention_days, w.retention_days),
    cleanup_at_percent = coalesce(p_cleanup_at_percent, w.cleanup_at_percent),
    status = case when excluded.kind = 'managed' then 'ready'
                  when w.endpoint is not distinct from excluded.endpoint and w.kind = excluded.kind then w.status
                  else 'provisioning' end,
    last_error = case when excluded.kind = 'managed' then null else w.last_error end,
    updated_at = now()
  returning * into v_row;
  delete from public.workspace_tickets t where t.project_id = p_project_id and t.audience is distinct from v_row.endpoint;
  return to_jsonb(v_row);
end;
$function$;
revoke all on function public.set_project_workspace(p_project_id uuid, p_kind text, p_endpoint text, p_quota_bytes bigint, p_retention_days integer, p_cleanup_at_percent integer) from public;
revoke all on function public.set_project_workspace(p_project_id uuid, p_kind text, p_endpoint text, p_quota_bytes bigint, p_retention_days integer, p_cleanup_at_percent integer) from anon;
revoke all on function public.set_project_workspace(p_project_id uuid, p_kind text, p_endpoint text, p_quota_bytes bigint, p_retention_days integer, p_cleanup_at_percent integer) from authenticated;
grant execute on function public.set_project_workspace(p_project_id uuid, p_kind text, p_endpoint text, p_quota_bytes bigint, p_retention_days integer, p_cleanup_at_percent integer) to authenticated;
grant execute on function public.set_project_workspace(p_project_id uuid, p_kind text, p_endpoint text, p_quota_bytes bigint, p_retention_days integer, p_cleanup_at_percent integer) to service_role;
-- previous version of public.commit_workspace_file(p_project_id uuid, p_path text, p_base text, p_sha256 text)
drop function if exists public.commit_workspace_file(p_project_id uuid, p_path text, p_base text, p_sha256 text);
CREATE OR REPLACE FUNCTION public.commit_workspace_file(p_project_id uuid, p_path text, p_base text, p_sha256 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_blob public.workspace_blobs%rowtype;
  v_current public.workspace_files%rowtype;
begin
  if not private.workspace_writer(p_project_id) then
    raise exception 'not_workspace_writer' using errcode = '42501';
  end if;
  if not private.is_workspace_path(p_path) then
    raise exception 'bad_workspace_path' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_project_id::text, 7));
  select * into v_blob from public.workspace_blobs b where b.project_id = p_project_id and b.sha256 = p_sha256 for update;
  if not found or v_blob.state = 'trash'
     or not exists (select 1 from storage.objects o where o.bucket_id = 'workspaces' and o.name = p_project_id::text || '/blobs/' || p_sha256) then
    raise exception 'workspace_blob_missing' using errcode = 'P0002';
  end if;
  select * into v_current from public.workspace_files f where f.project_id = p_project_id and f.path = p_path for update;
  if (p_base is null and found) or (p_base is not null and (not found or v_current.sha256 <> p_base)) then
    return jsonb_build_object('ok', false, 'current', case when found then v_current.sha256 end);
  end if;
  -- A folder and a file cannot share a name.
  if exists (select 1 from public.workspace_files f where f.project_id = p_project_id and (f.path like p_path || '/%' or p_path like f.path || '/%')) then
    raise exception 'workspace_path_clash' using errcode = '22023';
  end if;
  insert into public.workspace_files (project_id, path, sha256, size, updated_by, updated_at)
    values (p_project_id, p_path, p_sha256, v_blob.size, auth.uid(), now())
    on conflict (project_id, path) do update set sha256 = excluded.sha256, size = excluded.size, updated_by = excluded.updated_by, updated_at = now();
  update public.workspace_blobs b set state = 'stored', released_at = null where b.project_id = p_project_id and b.sha256 = p_sha256;
  if found and v_current.sha256 is distinct from p_sha256 and v_current.sha256 is not null then
    perform private.release_workspace_blob(p_project_id, v_current.sha256);
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.commit_workspace_file(p_project_id uuid, p_path text, p_base text, p_sha256 text) from public;
revoke all on function public.commit_workspace_file(p_project_id uuid, p_path text, p_base text, p_sha256 text) from anon;
revoke all on function public.commit_workspace_file(p_project_id uuid, p_path text, p_base text, p_sha256 text) from authenticated;
grant execute on function public.commit_workspace_file(p_project_id uuid, p_path text, p_base text, p_sha256 text) to authenticated;
grant execute on function public.commit_workspace_file(p_project_id uuid, p_path text, p_base text, p_sha256 text) to service_role;
-- previous version of public.delete_workspace_file(p_project_id uuid, p_path text, p_base text)
drop function if exists public.delete_workspace_file(p_project_id uuid, p_path text, p_base text);
CREATE OR REPLACE FUNCTION public.delete_workspace_file(p_project_id uuid, p_path text, p_base text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_current public.workspace_files%rowtype;
begin
  if not private.workspace_writer(p_project_id) then
    raise exception 'not_workspace_writer' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_project_id::text, 7));
  select * into v_current from public.workspace_files f where f.project_id = p_project_id and f.path = p_path for update;
  if not found then
    return jsonb_build_object('ok', true);
  end if;
  if v_current.sha256 <> p_base then
    return jsonb_build_object('ok', false, 'current', v_current.sha256);
  end if;
  delete from public.workspace_files f where f.project_id = p_project_id and f.path = p_path;
  perform private.release_workspace_blob(p_project_id, v_current.sha256);
  return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.delete_workspace_file(p_project_id uuid, p_path text, p_base text) from public;
revoke all on function public.delete_workspace_file(p_project_id uuid, p_path text, p_base text) from anon;
revoke all on function public.delete_workspace_file(p_project_id uuid, p_path text, p_base text) from authenticated;
grant execute on function public.delete_workspace_file(p_project_id uuid, p_path text, p_base text) to authenticated;
grant execute on function public.delete_workspace_file(p_project_id uuid, p_path text, p_base text) to service_role;
commit;
