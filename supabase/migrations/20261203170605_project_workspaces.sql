-- Universal Workspace phase 3: remote and managed (0rqestra Cloud) workspaces for shared projects, so
-- members can work in the same project without GitHub.
--
-- project_workspaces says where a shared project's files live: managed (in this Supabase project's
-- Storage, private bucket "workspaces") or remote (a workspace server the project's owner runs, at a
-- public https address). It holds no credentials. Members read it; only the team owner changes it.
--
-- Managed workspaces cost nothing beyond the Supabase plan: no Edge Function, no scheduled job, no other
-- service. Every member reaches the files with their own session, and row-level security decides on every
-- request (removing a member or revoking their workspace access takes effect at once). Files are stored
-- by content (<project>/blobs/<sha256>), so a stored object is never overwritten; workspace_files maps
-- each path to its current content, changed only by commit_workspace_file when the version the writer
-- started from is still current (nobody overwrites someone else's change). Quotas: per project
-- (quota_bytes, at most 5 GB) and in total for all managed workspaces (private.workspace_limits, 20 GB by
-- default, well inside the plan's included storage); uploads that do not fit are refused before they
-- happen. Old versions and removed files are kept for retention_days, then cleaned up; when a project
-- passes cleanup_at_percent of its quota, the oldest of them go first. Current files are never removed
-- by the cleanup. Storage objects can only be deleted through the Storage API, so the members' apps run
-- the cleanup (claim_workspace_cleanup lists what may go; storage policies allow deleting only that).
--
-- Remote workspaces: an app asks for a ticket (issue_workspace_ticket) with the member's own session; the
-- ticket is random, bound to one member, one project and the server's address, valid for 15 minutes and
-- stored only as a SHA-256 hash. The owner's server checks it with check_workspace_ticket (publishable
-- key only), so it never sees a member's Supabase session.
--
-- Safe to run more than once.

-- ---- Settings and tables ------------------------------------------------------------------------------

create table if not exists private.workspace_limits (
  id boolean primary key default true check (id),
  total_bytes bigint not null default 21474836480 check (total_bytes > 0),
  max_file_bytes bigint not null default 26214400 check (max_file_bytes > 0)
);
insert into private.workspace_limits (id) values (true) on conflict (id) do nothing;
revoke all on private.workspace_limits from public, anon, authenticated;

create table if not exists public.project_workspaces (
  project_id uuid primary key references public.shared_projects (id) on delete cascade,
  kind text not null check (kind in ('managed', 'remote')),
  endpoint text check (endpoint is null or endpoint ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$' or endpoint ~ '^http://(localhost|127\.0\.0\.1)(:[0-9]{1,5})?$'),
  quota_bytes bigint not null default 1073741824 check (quota_bytes between 1048576 and 5368709120),
  retention_days integer not null default 30 check (retention_days between 1 and 365),
  cleanup_at_percent integer not null default 80 check (cleanup_at_percent between 50 and 95),
  status text not null default 'provisioning' check (status in ('provisioning', 'ready', 'failed', 'disabled')),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  created_by uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((kind = 'remote') = (endpoint is not null))
);
alter table public.project_workspaces enable row level security;
revoke all on public.project_workspaces from anon, authenticated;
grant select on public.project_workspaces to authenticated;
drop policy if exists "Members read their project's workspace" on public.project_workspaces;
create policy "Members read their project's workspace" on public.project_workspaces
  for select to authenticated using (private.is_project_member(project_id));

create table if not exists public.project_workspace_revocations (
  project_id uuid not null references public.shared_projects (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  revoked_by uuid not null references auth.users (id) on delete cascade,
  revoked_at timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index if not exists project_workspace_revocations_user_idx on public.project_workspace_revocations (user_id);
create index if not exists project_workspace_revocations_by_idx on public.project_workspace_revocations (revoked_by);
alter table public.project_workspace_revocations enable row level security;
revoke all on public.project_workspace_revocations from anon, authenticated;
grant select on public.project_workspace_revocations to authenticated;
drop policy if exists "Members see who lost workspace access" on public.project_workspace_revocations;
create policy "Members see who lost workspace access" on public.project_workspace_revocations
  for select to authenticated using (private.is_project_member(project_id));

-- Each managed path and the content it has now.
create table if not exists public.workspace_files (
  project_id uuid not null references public.shared_projects (id) on delete cascade,
  path text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size bigint not null check (size >= 0),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (project_id, path)
);
create index if not exists workspace_files_blob_idx on public.workspace_files (project_id, sha256);
create index if not exists workspace_files_updated_by_idx on public.workspace_files (updated_by);
alter table public.workspace_files enable row level security;
revoke all on public.workspace_files from anon, authenticated;
grant select on public.workspace_files to authenticated;

-- Every stored content of a managed workspace, also old versions, until the cleanup removes it. No
-- foreign key to the project: when a project is deleted its rows stay, so the space is still counted and
-- the uploader's app can clean it up (claim_orphaned_workspace_blobs).
create table if not exists public.workspace_blobs (
  project_id uuid not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size bigint not null check (size >= 0),
  state text not null default 'pending' check (state in ('pending', 'stored', 'trash')),
  uploaded_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  -- When the last path using it changed or went away (null while a file uses it).
  released_at timestamptz,
  primary key (project_id, sha256)
);
create index if not exists workspace_blobs_uploaded_by_idx on public.workspace_blobs (uploaded_by);
create index if not exists workspace_blobs_released_idx on public.workspace_blobs (project_id, released_at) where released_at is not null;
alter table public.workspace_blobs enable row level security;
revoke all on public.workspace_blobs from anon, authenticated;

-- No grants at all: tickets are reached only through the functions below.
create table if not exists public.workspace_tickets (
  token_hash bytea primary key,
  project_id uuid not null references public.shared_projects (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  audience text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists workspace_tickets_project_idx on public.workspace_tickets (project_id);
create index if not exists workspace_tickets_user_idx on public.workspace_tickets (user_id);
create index if not exists workspace_tickets_expires_idx on public.workspace_tickets (expires_at);
alter table public.workspace_tickets enable row level security;
revoke all on public.workspace_tickets from anon, authenticated;

-- ---- Access ---------------------------------------------------------------------------------------------

-- The caller's role in a project's workspace: their team role while they are a member, the workspace is
-- not disabled and their workspace access is not revoked; otherwise null.
create or replace function private.workspace_role(p_project_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select m.role
  from public.shared_projects p
  join public.team_members m on m.team_id = p.team_id and m.user_id = (select auth.uid())
  join public.project_workspaces w on w.project_id = p.id and w.status <> 'disabled'
  where p.id = p_project_id
    and not exists (select 1 from public.project_workspace_revocations r where r.project_id = p.id and r.user_id = m.user_id);
$$;

create or replace function private.workspace_writer(p_project_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(private.workspace_role(p_project_id) in ('owner', 'member'), false);
$$;

-- "<project uuid>/blobs/<sha256>" → the project, or null for any other name.
create or replace function private.workspace_object_project(p_name text) returns uuid
language sql immutable set search_path = '' as $$
  select case when p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/blobs/[0-9a-f]{64}$'
    then split_part(p_name, '/', 1)::uuid end;
$$;

-- A relative path inside a workspace: no empty, "." or ".." parts, no backslashes, colons or control
-- characters, not the app's own ".orqestra" folder, at most 400 characters.
create or replace function private.is_workspace_path(p text) returns boolean
language sql immutable set search_path = '' as $$
  select p is not null and char_length(p) between 1 and 400
    and p !~ '[\\:[:cntrl:]]' and p !~ '(^|/)\.{1,2}(/|$)' and p !~ '(^/|/$|//)'
    and lower(split_part(p, '/', 1)) <> '.orqestra';
$$;

-- What the storage policies may know about a stored content (members cannot read workspace_blobs).
create or replace function private.workspace_object_state(p_name text) returns text
language sql stable security definer set search_path = '' as $$
  select b.state from public.workspace_blobs b
  where b.project_id = private.workspace_object_project(p_name) and b.sha256 = split_part(p_name, '/', 3);
$$;

-- Whether the caller may delete a stored content: it is marked for the cleanup, and the caller writes to
-- the project, or uploaded it to a project that has been deleted since.
create or replace function private.workspace_object_deletable(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.workspace_blobs b
    where b.project_id = private.workspace_object_project(p_name) and b.sha256 = split_part(p_name, '/', 3) and b.state = 'trash'
      and (private.workspace_writer(b.project_id)
        or (b.uploaded_by = (select auth.uid()) and not exists (select 1 from public.shared_projects p where p.id = b.project_id))));
$$;

drop policy if exists "Members read their managed workspace" on public.workspace_files;
create policy "Members read their managed workspace" on public.workspace_files
  for select to authenticated using (private.workspace_role(project_id) is not null);

-- ---- Storage: one private bucket; members read, writers upload what they announced, the cleanup deletes --

insert into storage.buckets (id, name, public, file_size_limit)
  values ('workspaces', 'workspaces', false, 26214400)
  on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

drop policy if exists "Workspace members read files" on storage.objects;
create policy "Workspace members read files" on storage.objects for select to authenticated
  using (bucket_id = 'workspaces' and (private.workspace_role(private.workspace_object_project(name)) is not null
    -- a content marked for the cleanup is visible to whoever may delete it (a delete needs to see the row)
    or private.workspace_object_deletable(name)));

drop policy if exists "Workspace writers upload announced files" on storage.objects;
create policy "Workspace writers upload announced files" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'workspaces'
    and private.workspace_writer(private.workspace_object_project(name))
    and private.workspace_object_state(name) = 'pending'
  );

drop policy if exists "Workspace cleanup deletes released files" on storage.objects;
create policy "Workspace cleanup deletes released files" on storage.objects for delete to authenticated
  using (bucket_id = 'workspaces' and private.workspace_object_deletable(name));

-- ---- Functions --------------------------------------------------------------------------------------------

drop function if exists public.set_project_workspace(uuid, text, text, bigint);
drop function if exists public.set_project_workspace(uuid, text, text, bigint, integer, integer);
drop function if exists public.set_project_workspace_status(uuid, text, text);
drop function if exists public.issue_workspace_ticket(uuid);
drop function if exists public.revoke_workspace_access(uuid, uuid);
drop function if exists public.restore_workspace_access(uuid, uuid);

-- The team owner sets (or changes) where the project's files live, its quota and how long old versions
-- are kept. A managed workspace is ready at once (the bucket exists); a remote one is ready once the
-- owner's app has provisioned it on the server. Changing the server address ends tickets for the old one.
create or replace function public.set_project_workspace(p_project_id uuid, p_kind text, p_endpoint text default null, p_quota_bytes bigint default null,
  p_retention_days integer default null, p_cleanup_at_percent integer default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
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
$$;

-- The owner's app reports the result of provisioning a remote workspace (ready, or failed with a reason).
create or replace function public.set_project_workspace_status(p_project_id uuid, p_status text, p_error text default null)
returns boolean
language plpgsql security definer set search_path = '' as $$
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
$$;

-- How full a managed workspace is: all stored content (also old versions, which the cleanup removes),
-- what the current files use, the quota, a warning level, and the total for all managed workspaces.
create or replace function public.workspace_usage(p_project_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_ws public.project_workspaces%rowtype;
  v_used bigint;
  v_current bigint;
  v_files integer;
  v_total bigint;
  v_cap bigint;
  v_percent numeric;
begin
  if private.workspace_role(p_project_id) is null then
    if private.is_project_member(p_project_id) and exists (select 1 from public.project_workspace_revocations r where r.project_id = p_project_id and r.user_id = auth.uid()) then
      raise exception 'workspace_access_revoked' using errcode = '42501';
    end if;
    raise exception 'not_project_member' using errcode = '42501';
  end if;
  select * into v_ws from public.project_workspaces w where w.project_id = p_project_id;
  select coalesce(sum(b.size), 0) into v_used from public.workspace_blobs b where b.project_id = p_project_id;
  select coalesce(sum(b.size), 0) into v_current from public.workspace_blobs b
    where b.project_id = p_project_id and exists (select 1 from public.workspace_files f where f.project_id = b.project_id and f.sha256 = b.sha256);
  select count(*) into v_files from public.workspace_files f where f.project_id = p_project_id;
  select coalesce(sum(b.size), 0) into v_total from public.workspace_blobs b;
  select l.total_bytes into v_cap from private.workspace_limits l;
  v_percent := round(100.0 * v_used / greatest(v_ws.quota_bytes, 1), 1);
  return jsonb_build_object(
    'quota_bytes', v_ws.quota_bytes, 'used_bytes', v_used, 'current_bytes', v_current, 'history_bytes', v_used - v_current,
    'files', v_files, 'percent', v_percent, 'retention_days', v_ws.retention_days, 'cleanup_at_percent', v_ws.cleanup_at_percent,
    'warning', case when v_used >= v_ws.quota_bytes then 'full' when v_percent >= 95 then 'almost_full' when v_percent >= v_ws.cleanup_at_percent then 'high' end,
    'cloud_used_bytes', v_total, 'cloud_total_bytes', v_cap,
    'cloud_warning', case when v_total >= v_cap then 'full' when v_total >= v_cap * 0.9 then 'almost_full' end);
end;
$$;

-- Before uploading content: "exists" (already stored; nothing to upload), "upload" (announced; the
-- storage policy now lets this member upload it), "full" (the project's quota) or "cloud_full" (the total
-- for all managed workspaces). Full answers come before any upload, so nothing is uploaded that does not fit.
create or replace function public.begin_workspace_upload(p_project_id uuid, p_sha256 text, p_size bigint)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_ws public.project_workspaces%rowtype;
  v_blob public.workspace_blobs%rowtype;
  v_used bigint;
  v_total bigint;
  v_limits private.workspace_limits%rowtype;
begin
  if not private.workspace_writer(p_project_id) then
    raise exception 'not_workspace_writer' using errcode = '42501';
  end if;
  select * into v_ws from public.project_workspaces w where w.project_id = p_project_id;
  if v_ws.kind <> 'managed' then
    raise exception 'not_managed' using errcode = '22023';
  end if;
  select * into v_limits from private.workspace_limits;
  if p_sha256 !~ '^[0-9a-f]{64}$' or p_size is null or p_size < 0 then
    raise exception 'bad_upload' using errcode = '22023';
  end if;
  if p_size > v_limits.max_file_bytes then
    return jsonb_build_object('status', 'too_large', 'max_file_bytes', v_limits.max_file_bytes);
  end if;
  -- One upload decision at a time per project, so two writers cannot both pass the quota check.
  perform pg_advisory_xact_lock(hashtextextended(p_project_id::text, 7));
  select * into v_blob from public.workspace_blobs b where b.project_id = p_project_id and b.sha256 = p_sha256 for update;
  if found and v_blob.state = 'stored' then
    return jsonb_build_object('status', 'exists');
  end if;
  if found and v_blob.state = 'pending' then
    return jsonb_build_object('status', 'upload');
  end if;
  select coalesce(sum(b.size), 0) into v_used from public.workspace_blobs b where b.project_id = p_project_id and b.sha256 <> p_sha256;
  if v_used + p_size > v_ws.quota_bytes then
    return jsonb_build_object('status', 'full', 'used_bytes', v_used, 'quota_bytes', v_ws.quota_bytes);
  end if;
  select coalesce(sum(b.size), 0) into v_total from public.workspace_blobs b where not (b.project_id = p_project_id and b.sha256 = p_sha256);
  if v_total + p_size > v_limits.total_bytes then
    return jsonb_build_object('status', 'cloud_full');
  end if;
  -- A content waiting for the cleanup is taken back (its object may still exist: then it is reused).
  insert into public.workspace_blobs as b (project_id, sha256, size, state, uploaded_by)
    values (p_project_id, p_sha256, p_size, 'pending', auth.uid())
    on conflict (project_id, sha256) do update set state = 'pending', size = excluded.size, uploaded_by = excluded.uploaded_by, created_at = now(), released_at = null;
  return jsonb_build_object('status', 'upload');
end;
$$;

-- Releases a content when no path uses it any more (the cleanup may then remove it after the retention).
create or replace function private.release_workspace_blob(p_project_id uuid, p_sha256 text) returns void
language sql security definer set search_path = '' as $$
  update public.workspace_blobs b set released_at = now()
    where b.project_id = p_project_id and b.sha256 = p_sha256 and b.released_at is null
      and not exists (select 1 from public.workspace_files f where f.project_id = p_project_id and f.sha256 = p_sha256);
$$;

-- Points a path at uploaded content if the path still has the version the writer started from (null: the
-- path must not exist). Returns {"ok": true} or {"ok": false, "current": <sha or null>}.
create or replace function public.commit_workspace_file(p_project_id uuid, p_path text, p_base text, p_sha256 text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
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
$$;

create or replace function public.delete_workspace_file(p_project_id uuid, p_path text, p_base text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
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
$$;

-- The cleanup, run by any writer's app (no scheduled job is needed): marks what may go and returns the
-- storage names to delete through the Storage API. What may go: uploads never committed (older than a
-- day), contents no file uses any more after retention_days, and, while the project is at or above
-- cleanup_at_percent of its quota or a new upload of p_need_bytes would not fit, the oldest released
-- contents until it is 10 points below that level and the upload fits. Contents a file uses now are
-- never marked.
drop function if exists public.claim_workspace_cleanup(uuid);
create or replace function public.claim_workspace_cleanup(p_project_id uuid, p_need_bytes bigint default 0)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_ws public.project_workspaces%rowtype;
  v_used bigint;
  v_target bigint;
begin
  if not private.workspace_writer(p_project_id) then
    raise exception 'not_workspace_writer' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_project_id::text, 7));
  select * into v_ws from public.project_workspaces w where w.project_id = p_project_id;
  update public.workspace_blobs b set state = 'trash'
    where b.project_id = p_project_id and b.state <> 'trash'
      and not exists (select 1 from public.workspace_files f where f.project_id = b.project_id and f.sha256 = b.sha256)
      and ((b.state = 'pending' and b.created_at < now() - interval '1 day')
        or (b.released_at is not null and b.released_at < now() - make_interval(days => v_ws.retention_days)));
  select coalesce(sum(b.size), 0) into v_used from public.workspace_blobs b where b.project_id = p_project_id and b.state <> 'trash';
  if v_used * 100 >= v_ws.quota_bytes * v_ws.cleanup_at_percent or v_used + greatest(p_need_bytes, 0) > v_ws.quota_bytes then
    v_target := least(v_ws.quota_bytes * greatest(v_ws.cleanup_at_percent - 10, 0) / 100, v_ws.quota_bytes - greatest(p_need_bytes, 0));
    update public.workspace_blobs b set state = 'trash'
      from (
        select x.sha256, sum(x.size) over (order by x.released_at, x.sha256) as freed
        from public.workspace_blobs x
        where x.project_id = p_project_id and x.state = 'stored' and x.released_at is not null
          and not exists (select 1 from public.workspace_files f where f.project_id = x.project_id and f.sha256 = x.sha256)
      ) o
      where b.project_id = p_project_id and b.sha256 = o.sha256 and (o.freed - (select size from public.workspace_blobs y where y.project_id = p_project_id and y.sha256 = o.sha256)) < v_used - v_target;
  end if;
  return jsonb_build_object('names', coalesce((select jsonb_agg(p_project_id::text || '/blobs/' || b.sha256 order by b.sha256)
    from public.workspace_blobs b where b.project_id = p_project_id and b.state = 'trash'), '[]'::jsonb));
end;
$$;

-- After the Storage API deleted them: forgets the marked contents whose objects are gone.
create or replace function public.finish_workspace_cleanup(p_project_id uuid)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_n integer;
begin
  if not private.workspace_writer(p_project_id) and exists (select 1 from public.shared_projects p where p.id = p_project_id) then
    raise exception 'not_workspace_writer' using errcode = '42501';
  end if;
  delete from public.workspace_blobs b
    where b.project_id = p_project_id and b.state = 'trash'
      and (private.workspace_writer(p_project_id) or b.uploaded_by = auth.uid())
      and not exists (select 1 from storage.objects o where o.bucket_id = 'workspaces' and o.name = b.project_id::text || '/blobs/' || b.sha256);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Contents this person uploaded to projects that were deleted since: marked for their app to delete, so
-- removed projects do not keep using space.
create or replace function public.claim_orphaned_workspace_blobs()
returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  update public.workspace_blobs b set state = 'trash'
    where b.uploaded_by = auth.uid() and not exists (select 1 from public.shared_projects p where p.id = b.project_id);
  return jsonb_build_object('names', coalesce((select jsonb_agg(b.project_id::text || '/blobs/' || b.sha256)
    from public.workspace_blobs b where b.uploaded_by = auth.uid() and b.state = 'trash'
      and not exists (select 1 from public.shared_projects p where p.id = b.project_id)), '[]'::jsonb),
    'projects', coalesce((select jsonb_agg(distinct b.project_id) from public.workspace_blobs b where b.uploaded_by = auth.uid() and b.state = 'trash'
      and not exists (select 1 from public.shared_projects p where p.id = b.project_id)), '[]'::jsonb));
end;
$$;

-- A ticket for the member's own access to the project's (owner-run) workspace server.
create or replace function public.issue_workspace_ticket(p_project_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_ws public.project_workspaces%rowtype;
  v_ticket text;
  v_expires timestamptz := now() + interval '15 minutes';
begin
  if v_uid is null or not private.is_project_member(p_project_id) then
    raise exception 'not_project_member' using errcode = '42501';
  end if;
  if exists (select 1 from public.project_workspace_revocations r where r.project_id = p_project_id and r.user_id = v_uid) then
    raise exception 'workspace_access_revoked' using errcode = '42501';
  end if;
  select * into v_ws from public.project_workspaces w where w.project_id = p_project_id;
  if not found or v_ws.status = 'disabled' or v_ws.kind <> 'remote' then
    raise exception 'no_workspace' using errcode = 'P0002';
  end if;
  delete from public.workspace_tickets t where t.expires_at < now() - interval '1 hour';
  -- 244 random bits from two version-4 UUIDs (gen_random_uuid uses a strong random source).
  v_ticket := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into public.workspace_tickets (token_hash, project_id, user_id, audience, expires_at)
    values (sha256(convert_to(v_ticket, 'UTF8')), p_project_id, v_uid, v_ws.endpoint, v_expires);
  return jsonb_build_object('ticket', v_ticket, 'endpoint', v_ws.endpoint, 'expires_at', v_expires);
end;
$$;

-- For owner-run workspace servers (callable with the publishable key only): who holds this ticket and
-- with which role, if it is valid for this server and project and the person still has access.
create or replace function public.check_workspace_ticket(p_ticket text, p_audience text, p_project_id uuid)
returns table (user_id uuid, role text, expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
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
$$;

-- The owner ends (or gives back) one member's workspace access without removing them from the project.
create or replace function public.revoke_workspace_access(p_project_id uuid, p_user_id uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_team uuid;
begin
  select p.team_id into v_team from public.shared_projects p where p.id = p_project_id;
  if v_team is null or not private.is_team_owner(v_team) then
    raise exception 'not_team_owner' using errcode = '42501';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'cannot_revoke_self' using errcode = '22023';
  end if;
  insert into public.project_workspace_revocations (project_id, user_id, revoked_by) values (p_project_id, p_user_id, auth.uid())
    on conflict (project_id, user_id) do nothing;
  delete from public.workspace_tickets t where t.project_id = p_project_id and t.user_id = p_user_id;
  return true;
end;
$$;

create or replace function public.restore_workspace_access(p_project_id uuid, p_user_id uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_team uuid;
begin
  select p.team_id into v_team from public.shared_projects p where p.id = p_project_id;
  if v_team is null or not private.is_team_owner(v_team) then
    raise exception 'not_team_owner' using errcode = '42501';
  end if;
  delete from public.project_workspace_revocations r where r.project_id = p_project_id and r.user_id = p_user_id;
  return true;
end;
$$;

-- Leaving or being removed from a team ends that person's tickets for its projects at once.
create or replace function private.end_workspace_tickets() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.workspace_tickets t
    using public.shared_projects p
    where p.id = t.project_id and p.team_id = old.team_id and t.user_id = old.user_id;
  return old;
end;
$$;
drop trigger if exists team_members_end_workspace_tickets on public.team_members;
create trigger team_members_end_workspace_tickets after delete on public.team_members
  for each row execute function private.end_workspace_tickets();

revoke all on function private.workspace_role(uuid), private.workspace_writer(uuid), private.workspace_object_project(text), private.is_workspace_path(text),
  private.workspace_object_state(text), private.workspace_object_deletable(text), private.release_workspace_blob(uuid, text), private.end_workspace_tickets() from public, anon;
grant execute on function private.workspace_role(uuid), private.workspace_writer(uuid), private.workspace_object_project(text),
  private.workspace_object_state(text), private.workspace_object_deletable(text) to authenticated;
revoke all on function public.set_project_workspace(uuid, text, text, bigint, integer, integer), public.set_project_workspace_status(uuid, text, text),
  public.workspace_usage(uuid), public.begin_workspace_upload(uuid, text, bigint), public.commit_workspace_file(uuid, text, text, text),
  public.delete_workspace_file(uuid, text, text), public.claim_workspace_cleanup(uuid, bigint), public.finish_workspace_cleanup(uuid),
  public.claim_orphaned_workspace_blobs(), public.issue_workspace_ticket(uuid), public.revoke_workspace_access(uuid, uuid),
  public.restore_workspace_access(uuid, uuid) from public, anon;
revoke all on function public.check_workspace_ticket(text, text, uuid) from public;
grant execute on function public.set_project_workspace(uuid, text, text, bigint, integer, integer), public.set_project_workspace_status(uuid, text, text),
  public.workspace_usage(uuid), public.begin_workspace_upload(uuid, text, bigint), public.commit_workspace_file(uuid, text, text, text),
  public.delete_workspace_file(uuid, text, text), public.claim_workspace_cleanup(uuid, bigint), public.finish_workspace_cleanup(uuid),
  public.claim_orphaned_workspace_blobs(), public.issue_workspace_ticket(uuid), public.revoke_workspace_access(uuid, uuid),
  public.restore_workspace_access(uuid, uuid) to authenticated;
grant execute on function public.check_workspace_ticket(text, text, uuid) to anon, authenticated;
