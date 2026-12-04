-- Universal Workspace phase 6: who may configure a shared project's workspace.
--
-- Until now only the team owner could set where a shared project's files live. The owner may now also
-- authorize editors of the project as workspace admins (project_workspace_admins). An admin may set or
-- change the workspace (kind, server address, quota, retention) and report a remote workspace's status,
-- exactly as the owner can. Granting and ending admin rights, and revoking someone's workspace access,
-- stay with the owner. An admin who becomes a viewer, leaves the team or loses workspace access loses the
-- right at once: it is checked on every call, never cached.
-- Invitees keep inheriting the configured workspace (project_workspaces is read by every member).

create table if not exists public.project_workspace_admins (
  project_id uuid not null references public.shared_projects (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  granted_by uuid not null references auth.users (id) on delete cascade,
  granted_at timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index if not exists project_workspace_admins_user_idx on public.project_workspace_admins (user_id);
create index if not exists project_workspace_admins_granted_by_idx on public.project_workspace_admins (granted_by);
alter table public.project_workspace_admins enable row level security;
revoke all on public.project_workspace_admins from anon, authenticated;
grant select on public.project_workspace_admins to authenticated;
drop policy if exists "Members see their project's workspace admins" on public.project_workspace_admins;
create policy "Members see their project's workspace admins" on public.project_workspace_admins
  for select to authenticated using (private.is_project_member(project_id));

-- Whether the caller may configure the project's workspace: the team owner, or an authorized admin who
-- is still an editor of the project and whose workspace access has not been revoked.
create or replace function private.can_configure_workspace(p_project_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select private.is_team_owner(p.team_id)
      or (exists (select 1 from public.project_workspace_admins a where a.project_id = p.id and a.user_id = (select auth.uid()))
          and exists (select 1 from public.team_members m where m.team_id = p.team_id and m.user_id = (select auth.uid()) and m.role = 'member')
          and not exists (select 1 from public.project_workspace_revocations r where r.project_id = p.id and r.user_id = (select auth.uid())))
    from public.shared_projects p where p.id = p_project_id), false);
$$;
revoke all on function private.can_configure_workspace(uuid) from public, anon;
grant execute on function private.can_configure_workspace(uuid) to authenticated;

-- The owner authorizes (or stops authorizing) an editor of the project as a workspace admin.
create or replace function public.set_workspace_admin(p_project_id uuid, p_user_id uuid, p_allowed boolean)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_team uuid;
begin
  select p.team_id into v_team from public.shared_projects p where p.id = p_project_id;
  if v_team is null or not private.is_team_owner(v_team) then
    raise exception 'not_team_owner' using errcode = '42501';
  end if;
  if p_allowed then
    if not exists (select 1 from public.team_members m where m.team_id = v_team and m.user_id = p_user_id and m.role = 'member') then
      raise exception 'not_an_editor' using errcode = '22023';
    end if;
    insert into public.project_workspace_admins (project_id, user_id, granted_by) values (p_project_id, p_user_id, auth.uid())
      on conflict (project_id, user_id) do nothing;
  else
    delete from public.project_workspace_admins where project_id = p_project_id and user_id = p_user_id;
  end if;
  return true;
end;
$$;
revoke all on function public.set_workspace_admin(uuid, uuid, boolean) from public, anon;
grant execute on function public.set_workspace_admin(uuid, uuid, boolean) to authenticated;

-- The same functions as in …_project_workspaces.sql, now for the owner or an authorized admin.
create or replace function public.set_project_workspace(p_project_id uuid, p_kind text, p_endpoint text default null, p_quota_bytes bigint default null,
  p_retention_days integer default null, p_cleanup_at_percent integer default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_endpoint text := case when p_kind = 'remote' then rtrim(p_endpoint, '/') end;
  v_row public.project_workspaces%rowtype;
begin
  if not private.can_configure_workspace(p_project_id) then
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
$$;

create or replace function public.set_project_workspace_status(p_project_id uuid, p_status text, p_error text default null)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not private.can_configure_workspace(p_project_id) then
    raise exception 'not_team_owner' using errcode = '42501';
  end if;
  if p_status not in ('provisioning', 'ready', 'failed', 'disabled') then
    raise exception 'bad_workspace_status' using errcode = '22023';
  end if;
  update public.project_workspaces set status = p_status, last_error = left(p_error, 500), updated_at = now() where project_id = p_project_id;
  return found;
end;
$$;

revoke all on function public.set_project_workspace(uuid, text, text, bigint, integer, integer), public.set_project_workspace_status(uuid, text, text) from public, anon;
grant execute on function public.set_project_workspace(uuid, text, text, bigint, integer, integer), public.set_project_workspace_status(uuid, text, text) to authenticated;

-- The workspace server learns whether the ticket's holder may configure the workspace (owner or admin),
-- so an admin can provision a remote workspace too. Same checks as before otherwise.
drop function if exists public.check_workspace_ticket(text, text, uuid);
create function public.check_workspace_ticket(p_ticket text, p_audience text, p_project_id uuid)
returns table (user_id uuid, role text, expires_at timestamptz, can_configure boolean)
language sql stable security definer set search_path = '' as $$
  select t.user_id, m.role, t.expires_at,
    m.role = 'owner' or (m.role = 'member' and exists (select 1 from public.project_workspace_admins a where a.project_id = t.project_id and a.user_id = t.user_id))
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
$$;
revoke all on function public.check_workspace_ticket(text, text, uuid) from public;
grant execute on function public.check_workspace_ticket(text, text, uuid) to anon, authenticated;
