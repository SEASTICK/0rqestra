-- The hosted app follows its files. When the files of a hosted shared project have changed since the running version was built,
-- and have then been still for a moment, a deploy is queued in the name of the person who deployed last. Nobody's app has to be open.
--
-- Only a change that is newer than the last command counts: after a rollback, a stop or a failed build, nothing is queued until
-- someone changes a file again. Only Cloud workspaces (kind 'managed'), whose files and changes the database holds.
--
-- Off switch: update private.hosting_settings set auto_deploy = false;
-- Take it back: supabase/deploy/rollback-20261224120000_hosting_auto_deploy.sql. A worker without this function goes on as before.
begin;

alter table private.hosting_settings add column if not exists auto_deploy boolean not null default true;

create or replace function public.hosting_auto_deploy(p_worker text, p_quiet_seconds integer default 20)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  cfg record;
  h record;
  changed timestamptz;
  last record;
  deploy record;
  who uuid;
  n integer := 0;
begin
  if p_worker is null or p_worker !~ '^[A-Za-z0-9_.-]{1,64}$' or p_quiet_seconds is null or p_quiet_seconds not between 0 and 3600 then raise exception 'hosting_bad_claim'; end if;
  if to_regprocedure('private.cloud_worker_check(text)') is not null then execute 'select private.cloud_worker_check($1)' using p_worker; end if;
  select enabled, auto_deploy, max_pending into cfg from private.hosting_settings where private.hosting_settings.id;
  if not coalesce(cfg.enabled and cfg.auto_deploy, false) then return 0; end if;
  for h in
    select p.owner_id, p.project_id, p.shared_project_id
    from public.hosted_projects p
    join public.hosting_status s on s.owner_id = p.owner_id and s.project_id = p.project_id
    join public.project_workspaces w on w.project_id = p.shared_project_id and w.kind = 'managed' and w.status = 'ready'
    join public.workspace_heads head on head.project_id = p.shared_project_id
    where p.access = 'shared' and s.status->>'state' = 'running'
      and case when s.status->>'workspaceVersion' ~ '^[0-9]{1,15}$' then head.seq > (s.status->>'workspaceVersion')::bigint else false end
    for update of p skip locked
  loop
    select max(e.created_at) into changed from public.workspace_events e where e.project_id = h.shared_project_id and e.kind like 'file.%';
    if changed is null or changed > now() - make_interval(secs => p_quiet_seconds) then continue; end if;
    select r.status, r.created_at into last from public.hosting_requests r
      where r.owner_id = h.owner_id and r.project_id = h.project_id order by r.created_at desc limit 1;
    if not found or last.status in ('queued', 'running') or last.created_at >= changed then continue; end if;
    -- How it was deployed last (the app's folder, the limits) is how it is deployed again.
    select r.manual, r.limits, r.requested_by into deploy from public.hosting_requests r
      where r.owner_id = h.owner_id and r.project_id = h.project_id and r.action = 'deploy' order by r.created_at desc limit 1;
    if not found then continue; end if;
    who := coalesce(deploy.requested_by, h.owner_id);
    if not exists (select 1 from public.shared_projects sp join public.team_members m on m.team_id = sp.team_id
                   where sp.id = h.shared_project_id and m.user_id = who and m.role in ('owner', 'member')) then continue; end if;
    if exists (select 1 from public.project_workspace_revocations v where v.project_id = h.shared_project_id and v.user_id = who) then continue; end if;
    if (select count(*) from public.hosting_requests r where r.owner_id = h.owner_id and r.status in ('queued', 'running')) >= cfg.max_pending then continue; end if;
    insert into public.hosting_requests (owner_id, project_id, action, manual, limits, requested_by)
    values (h.owner_id, h.project_id, 'deploy', deploy.manual, deploy.limits, deploy.requested_by);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.hosting_auto_deploy(text, integer) from public, anon, authenticated;
grant execute on function public.hosting_auto_deploy(text, integer) to service_role;

do $$
declare
  role_name text;
begin
  foreach role_name in array array['hosting_worker', 'cloud_worker'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant execute on function public.hosting_auto_deploy(text, integer) to %I', role_name);
    end if;
  end loop;
end $$;

commit;
