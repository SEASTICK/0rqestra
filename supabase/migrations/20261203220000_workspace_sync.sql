-- Universal Workspace phase 4: automatic, incremental synchronization of a shared project's files between
-- members' computers without GitHub, and a durable, ordered log of what the team's agents are doing.
--
-- workspace_events is one ordered log per shared project. Each entry is compact (ids, a path, content
-- hashes, a few short words; never file contents, prompts, chat or output) and numbered by a per-project
-- sequence (workspace_heads.seq), which is the workspace's version. Kinds:
--   file.put / file.delete / file.rename   a managed workspace's file changed (written together with the
--                                          change itself, in the same transaction)
--   agent.activity / task.progress /       what a member's agents are doing (written by that member's app)
--   review.status / workspace.version
-- A client reads the entries after the last one it applied (workspace_changes) and replays them; replaying
-- an entry twice changes nothing, because each carries the content hash it leads to. A client further back
-- than the log reaches (entries are pruned after 30 days, or beyond the last 5,000) is told to resync: it
-- compares the whole file list instead. Each change carries the client's operation id (op_id): retrying an
-- operation whose answer was lost returns what the first attempt did, so a change is never applied twice.
--
-- Every new entry is announced on the project's private briefs topic ("workspace_changed", with the new
-- version only), which only members may listen to; a missed announcement is recovered by the next read.
--
-- Access: file entries are read by members with workspace access (private.workspace_role), work entries by
-- every project member. Only owners and editors write; viewers read. Paths the built-in sync rules refuse
-- (credentials such as .env files and private keys, dependencies, caches, the app's own folders) are refused
-- here too, whoever sends them (private.is_syncable_path; the apps and the workspace server apply the same
-- list). commit_workspace_file and delete_workspace_file (phase 3) now record their change in the log as
-- well, so an older app's Upload is seen by everyone.
--
-- No model calls, no scheduled job: plain rules in the database. Safe to run more than once.

-- ---- Tables ---------------------------------------------------------------------------------------------

create table if not exists public.workspace_heads (
  project_id uuid primary key references public.shared_projects (id) on delete cascade,
  seq bigint not null default 0 check (seq >= 0),
  -- The first sequence number still in the log (everything before it was pruned).
  oldest bigint not null default 1 check (oldest >= 1)
);
alter table public.workspace_heads enable row level security;
revoke all on public.workspace_heads from anon, authenticated;

create table if not exists public.workspace_events (
  project_id uuid not null references public.shared_projects (id) on delete cascade,
  seq bigint not null,
  op_id uuid not null,
  kind text not null check (kind in ('file.put', 'file.delete', 'file.rename', 'agent.activity', 'task.progress', 'review.status', 'workspace.version')),
  path text check (path is null or char_length(path) <= 400),
  from_path text check (from_path is null or char_length(from_path) <= 400),
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  base text check (base is null or base ~ '^[0-9a-f]{64}$'),
  size bigint check (size is null or size >= 0),
  info jsonb check (info is null or (jsonb_typeof(info) = 'object' and octet_length(info::text) <= 1024)),
  actor uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (project_id, seq),
  unique (project_id, op_id)
);
create index if not exists workspace_events_actor_idx on public.workspace_events (actor);
create index if not exists workspace_events_created_idx on public.workspace_events (project_id, created_at);
-- No grants: entries are read through workspace_changes and written through the functions below.
alter table public.workspace_events enable row level security;
revoke all on public.workspace_events from anon, authenticated;

-- ---- Rules ----------------------------------------------------------------------------------------------

-- A workspace path the built-in sync rules allow (apps/desktop/src/main/workspace/sync-policy.ts).
create or replace function private.is_syncable_path(p text) returns boolean
language sql immutable set search_path = '' as $$
  select private.is_workspace_path(p)
    and lower(p) !~ '(^|/)(\.git|\.orqestra|\.orqestra-sync|\.hg|\.svn|\.ssh|\.aws|\.gnupg|\.azure|\.kube|\.docker|node_modules|bower_components|jspm_packages|\.pnpm-store|\.venv|venv|__pypackages__|pods|\.cache|\.parcel-cache|\.turbo|\.next|\.nuxt|\.svelte-kit|\.angular|\.gradle|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.tox|__pycache__|\.terraform|graphify-out)/'
    and lower(regexp_replace(p, '^.*/', '')) !~ '^\.env$'
    and lower(regexp_replace(p, '^.*/', '')) !~ '^\.env\.(?!(example|sample|template|dist)$).+$'
    and lower(regexp_replace(p, '^.*/', '')) !~ '\.(pem|key|p12|pfx|p8|ppk|jks|keystore|kdbx|tfstate)$'
    and lower(regexp_replace(p, '^.*/', '')) !~ '\.tfstate\.[^/]+$'
    and lower(regexp_replace(p, '^.*/', '')) !~ '^id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$).*$'
    and lower(regexp_replace(p, '^.*/', '')) !~ '^(\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials|credentials|credentials\.json|\.secrets|secrets\.(json|ya?ml|toml))$'
    and lower(regexp_replace(p, '^.*/', '')) !~ '(\.pyc$|^\.ds_store$|^thumbs\.db$|^desktop\.ini$|^\.eslintcache$|\.sw[pox]$|^\.#|^~\$|\.(crdownload|part)$|\.orqestra-tmp$|~$)';
$$;

-- The caller's role in the project (owner, member = editor, viewer), or null when not a member.
create or replace function private.project_role(p_project_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select m.role from public.shared_projects p
  join public.team_members m on m.team_id = p.team_id and m.user_id = (select auth.uid())
  where p.id = p_project_id;
$$;

-- A short id of the app (run, task, agent): letters, digits, "_" and "-".
create or replace function private.is_short_id(v jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(v) = 'string' and (v #>> '{}') ~ '^[A-Za-z0-9_-]{1,80}$';
$$;

-- One line of text of at most n characters (no control characters), or absent when optional.
create or replace function private.is_line(v jsonb, n integer, optional boolean) returns boolean
language sql immutable set search_path = '' as $$
  select case when v is null then optional
    else jsonb_typeof(v) = 'string' and char_length(v #>> '{}') between 1 and n and (v #>> '{}') !~ '[[:cntrl:]]' end;
$$;

-- Whether a work entry's info has exactly the fields of its kind, each valid.
create or replace function private.work_info_ok(p_kind text, i jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(i) = 'object' and case p_kind
    when 'agent.activity' then
      (select coalesce(bool_and(k in ('action', 'runId', 'taskId', 'agentName', 'title')), true) from jsonb_object_keys(i) k)
      and (i ->> 'action') in ('run_started', 'task_started', 'task_done', 'task_failed', 'task_blocked', 'task_stopped', 'run_done', 'run_failed', 'run_stopped')
      and private.is_short_id(i -> 'runId') and (i -> 'taskId' is null or private.is_short_id(i -> 'taskId'))
      and private.is_line(i -> 'agentName', 48, true) and private.is_line(i -> 'title', 160, false)
    when 'task.progress' then
      (select coalesce(bool_and(k in ('runId', 'taskId', 'status', 'done', 'total', 'title')), true) from jsonb_object_keys(i) k)
      and private.is_short_id(i -> 'runId') and private.is_short_id(i -> 'taskId')
      and (i ->> 'status') in ('waiting', 'working', 'waiting_context', 'reviewing', 'done', 'unverified', 'failed', 'blocked', 'stopped')
      and jsonb_typeof(i -> 'done') = 'number' and jsonb_typeof(i -> 'total') = 'number'
      and (i ->> 'done')::numeric between 0 and 1000 and (i ->> 'total')::numeric between 1 and 1000 and (i ->> 'done')::numeric <= (i ->> 'total')::numeric
      and private.is_line(i -> 'title', 160, false)
    when 'review.status' then
      (select coalesce(bool_and(k in ('runId', 'taskId', 'status', 'reviewer', 'title', 'round')), true) from jsonb_object_keys(i) k)
      and private.is_short_id(i -> 'runId') and private.is_short_id(i -> 'taskId')
      and (i ->> 'status') in ('requested', 'in_review', 'approved', 'changes_requested', 'unverified')
      and private.is_line(i -> 'reviewer', 48, true) and private.is_line(i -> 'title', 160, false)
      and (i -> 'round' is null or (jsonb_typeof(i -> 'round') = 'number' and (i ->> 'round')::numeric between 0 and 100))
    when 'workspace.version' then
      (select coalesce(bool_and(k in ('version', 'files')), true) from jsonb_object_keys(i) k)
      and jsonb_typeof(i -> 'version') = 'number' and (i ->> 'version')::numeric >= 0
      and (i -> 'files' is null or (jsonb_typeof(i -> 'files') = 'number' and (i ->> 'files')::numeric >= 0))
    else false end;
$$;

revoke all on function private.is_syncable_path(text), private.project_role(uuid), private.is_short_id(jsonb), private.is_line(jsonb, integer, boolean), private.work_info_ok(text, jsonb) from public, anon;
grant execute on function private.is_syncable_path(text), private.project_role(uuid), private.is_short_id(jsonb), private.is_line(jsonb, integer, boolean), private.work_info_ok(text, jsonb) to authenticated;

-- Appends one entry, announces the new version, and now and then prunes old entries. Returns its seq.
create or replace function private.append_workspace_event(p_project_id uuid, p_op_id uuid, p_kind text, p_path text, p_from text,
  p_sha256 text, p_base text, p_size bigint, p_info jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_seq bigint;
begin
  -- The head row is locked until the transaction ends, so versions are handed out in commit order.
  insert into public.workspace_heads as h (project_id, seq) values (p_project_id, 1)
    on conflict (project_id) do update set seq = h.seq + 1
    returning h.seq into v_seq;
  insert into public.workspace_events (project_id, seq, op_id, kind, path, from_path, sha256, base, size, info, actor)
    values (p_project_id, v_seq, p_op_id, p_kind, p_path, p_from, p_sha256, p_base, p_size, p_info, auth.uid());
  perform realtime.send(jsonb_build_object('seq', v_seq), 'workspace_changed', 'teams:' || p_project_id::text || ':briefs', true);
  if v_seq % 100 = 0 then
    delete from public.workspace_events e where e.project_id = p_project_id
      and (e.seq <= v_seq - 5000 or (e.created_at < now() - interval '30 days' and e.seq < v_seq - 100));
    update public.workspace_heads h set oldest = coalesce((select min(e.seq) from public.workspace_events e where e.project_id = p_project_id), v_seq + 1)
      where h.project_id = p_project_id;
  end if;
  return v_seq;
end;
$$;
revoke all on function private.append_workspace_event(uuid, uuid, text, text, text, text, text, bigint, jsonb) from public, anon, authenticated;

-- An operation id already used in this project: its entry, or null.
create or replace function private.workspace_op(p_project_id uuid, p_op_id uuid) returns public.workspace_events
language sql stable security definer set search_path = '' as $$
  select e.* from public.workspace_events e where e.project_id = p_project_id and e.op_id = p_op_id;
$$;
revoke all on function private.workspace_op(uuid, uuid) from public, anon, authenticated;

-- ---- File changes (managed workspaces) -------------------------------------------------------------------

-- The phase 3 commit, now recording a file.put entry with the given operation id.
create or replace function private.commit_file(p_project_id uuid, p_op_id uuid, p_path text, p_base text, p_sha256 text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_blob public.workspace_blobs%rowtype;
  v_current public.workspace_files%rowtype;
  v_found boolean;
  v_seq bigint;
begin
  if not private.workspace_writer(p_project_id) then
    raise exception 'not_workspace_writer' using errcode = '42501';
  end if;
  if not private.is_workspace_path(p_path) then
    raise exception 'bad_workspace_path' using errcode = '22023';
  end if;
  if not private.is_syncable_path(p_path) then
    raise exception 'workspace_path_not_syncable' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_project_id::text, 7));
  select * into v_blob from public.workspace_blobs b where b.project_id = p_project_id and b.sha256 = p_sha256 for update;
  if not found or v_blob.state = 'trash'
     or not exists (select 1 from storage.objects o where o.bucket_id = 'workspaces' and o.name = p_project_id::text || '/blobs/' || p_sha256) then
    raise exception 'workspace_blob_missing' using errcode = 'P0002';
  end if;
  select * into v_current from public.workspace_files f where f.project_id = p_project_id and f.path = p_path for update;
  v_found := found;
  if (p_base is null and v_found) or (p_base is not null and (not v_found or v_current.sha256 <> p_base)) then
    return jsonb_build_object('ok', false, 'current', case when v_found then v_current.sha256 end);
  end if;
  if exists (select 1 from public.workspace_files f where f.project_id = p_project_id and (f.path like p_path || '/%' or p_path like f.path || '/%')) then
    raise exception 'workspace_path_clash' using errcode = '22023';
  end if;
  insert into public.workspace_files (project_id, path, sha256, size, updated_by, updated_at)
    values (p_project_id, p_path, p_sha256, v_blob.size, auth.uid(), now())
    on conflict (project_id, path) do update set sha256 = excluded.sha256, size = excluded.size, updated_by = excluded.updated_by, updated_at = now();
  update public.workspace_blobs b set state = 'stored', released_at = null where b.project_id = p_project_id and b.sha256 = p_sha256;
  if v_found and v_current.sha256 is distinct from p_sha256 then
    perform private.release_workspace_blob(p_project_id, v_current.sha256);
  end if;
  v_seq := private.append_workspace_event(p_project_id, p_op_id, 'file.put', p_path, null, p_sha256, case when v_found then v_current.sha256 end, v_blob.size, null);
  return jsonb_build_object('ok', true, 'seq', v_seq);
end;
$$;
revoke all on function private.commit_file(uuid, uuid, text, text, text) from public, anon, authenticated;

create or replace function private.delete_file(p_project_id uuid, p_op_id uuid, p_path text, p_base text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_current public.workspace_files%rowtype;
  v_seq bigint;
begin
  if not private.workspace_writer(p_project_id) then
    raise exception 'not_workspace_writer' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_project_id::text, 7));
  select * into v_current from public.workspace_files f where f.project_id = p_project_id and f.path = p_path for update;
  if not found then
    return jsonb_build_object('ok', true, 'seq', null);
  end if;
  if v_current.sha256 <> p_base then
    return jsonb_build_object('ok', false, 'current', v_current.sha256);
  end if;
  delete from public.workspace_files f where f.project_id = p_project_id and f.path = p_path;
  perform private.release_workspace_blob(p_project_id, v_current.sha256);
  v_seq := private.append_workspace_event(p_project_id, p_op_id, 'file.delete', p_path, null, null, v_current.sha256, null, null);
  return jsonb_build_object('ok', true, 'seq', v_seq);
end;
$$;
revoke all on function private.delete_file(uuid, uuid, text, text) from public, anon, authenticated;

-- Phase 3 entry points, unchanged for callers; their changes are now in the log too.
create or replace function public.commit_workspace_file(p_project_id uuid, p_path text, p_base text, p_sha256 text)
returns jsonb
language sql security definer set search_path = '' as $$
  select private.commit_file(p_project_id, gen_random_uuid(), p_path, p_base, p_sha256);
$$;

create or replace function public.delete_workspace_file(p_project_id uuid, p_path text, p_base text)
returns jsonb
language sql security definer set search_path = '' as $$
  select private.delete_file(p_project_id, gen_random_uuid(), p_path, p_base);
$$;

drop function if exists public.sync_put_file(uuid, uuid, text, text, text);
drop function if exists public.sync_delete_file(uuid, uuid, text, text);
drop function if exists public.sync_rename_file(uuid, uuid, text, text, text);
drop function if exists public.append_work_event(uuid, uuid, text, jsonb);
drop function if exists public.workspace_changes(uuid, bigint, integer);

-- Writes a file (as commit_workspace_file) under the client's operation id. Retrying the same operation
-- returns {"ok": true, "seq": …, "replayed": true}; an operation id reused for something else is refused.
create or replace function public.sync_put_file(p_project_id uuid, p_op_id uuid, p_path text, p_base text, p_sha256 text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_done public.workspace_events;
begin
  if not private.workspace_writer(p_project_id) then
    raise exception 'not_workspace_writer' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_project_id::text, 7));
  v_done := private.workspace_op(p_project_id, p_op_id);
  if v_done.seq is not null then
    if v_done.kind = 'file.put' and v_done.path = p_path and v_done.sha256 = p_sha256 then
      return jsonb_build_object('ok', true, 'seq', v_done.seq, 'replayed', true);
    end if;
    raise exception 'workspace_op_reused' using errcode = '22023';
  end if;
  return private.commit_file(p_project_id, p_op_id, p_path, p_base, p_sha256);
end;
$$;

create or replace function public.sync_delete_file(p_project_id uuid, p_op_id uuid, p_path text, p_base text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_done public.workspace_events;
begin
  if not private.workspace_writer(p_project_id) then
    raise exception 'not_workspace_writer' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_project_id::text, 7));
  v_done := private.workspace_op(p_project_id, p_op_id);
  if v_done.seq is not null then
    if v_done.kind = 'file.delete' and v_done.path = p_path then
      return jsonb_build_object('ok', true, 'seq', v_done.seq, 'replayed', true);
    end if;
    raise exception 'workspace_op_reused' using errcode = '22023';
  end if;
  return private.delete_file(p_project_id, p_op_id, p_path, p_base);
end;
$$;

-- Moves a file that still has the version the client saw (p_base) to a path that is free.
create or replace function public.sync_rename_file(p_project_id uuid, p_op_id uuid, p_from text, p_to text, p_base text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_done public.workspace_events;
  v_current public.workspace_files%rowtype;
  v_target text;
  v_seq bigint;
begin
  if not private.workspace_writer(p_project_id) then
    raise exception 'not_workspace_writer' using errcode = '42501';
  end if;
  if not private.is_syncable_path(p_from) or not private.is_syncable_path(p_to) or p_from = p_to then
    raise exception 'workspace_path_not_syncable' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_project_id::text, 7));
  v_done := private.workspace_op(p_project_id, p_op_id);
  if v_done.seq is not null then
    if v_done.kind = 'file.rename' and v_done.path = p_to and v_done.from_path = p_from then
      return jsonb_build_object('ok', true, 'seq', v_done.seq, 'replayed', true);
    end if;
    raise exception 'workspace_op_reused' using errcode = '22023';
  end if;
  select * into v_current from public.workspace_files f where f.project_id = p_project_id and f.path = p_from for update;
  if not found or v_current.sha256 <> p_base then
    return jsonb_build_object('ok', false, 'current', case when found then v_current.sha256 end, 'reason', 'source_changed');
  end if;
  select f.sha256 into v_target from public.workspace_files f where f.project_id = p_project_id and f.path = p_to;
  if found then
    return jsonb_build_object('ok', false, 'current', v_target, 'reason', 'target_exists');
  end if;
  if exists (select 1 from public.workspace_files f where f.project_id = p_project_id and f.path <> p_from and (f.path like p_to || '/%' or p_to like f.path || '/%')) then
    raise exception 'workspace_path_clash' using errcode = '22023';
  end if;
  update public.workspace_files f set path = p_to, updated_by = auth.uid(), updated_at = now() where f.project_id = p_project_id and f.path = p_from;
  v_seq := private.append_workspace_event(p_project_id, p_op_id, 'file.rename', p_to, p_from, v_current.sha256, v_current.sha256, v_current.size, null);
  return jsonb_build_object('ok', true, 'seq', v_seq);
end;
$$;

-- ---- Work entries -------------------------------------------------------------------------------------

-- A member's app records what its agents are doing: activity, task progress, review status, or the
-- workspace version it has reached. Owners and editors only; idempotent per operation id.
create or replace function public.append_work_event(p_project_id uuid, p_op_id uuid, p_kind text, p_info jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_done public.workspace_events;
  v_role text := private.project_role(p_project_id);
begin
  if v_role is null then
    raise exception 'not_project_member' using errcode = '42501';
  end if;
  if v_role not in ('owner', 'member') then
    raise exception 'project_read_only' using errcode = '42501';
  end if;
  if p_kind not in ('agent.activity', 'task.progress', 'review.status', 'workspace.version') or not coalesce(private.work_info_ok(p_kind, p_info), false) then
    raise exception 'bad_work_event' using errcode = '22023';
  end if;
  v_done := private.workspace_op(p_project_id, p_op_id);
  if v_done.seq is not null then
    return jsonb_build_object('ok', true, 'seq', v_done.seq, 'replayed', true);
  end if;
  return jsonb_build_object('ok', true, 'seq', private.append_workspace_event(p_project_id, p_op_id, p_kind, null, null, null, null, null, p_info));
end;
$$;

-- ---- Reading ------------------------------------------------------------------------------------------

-- The entries after p_since, in order (at most p_limit). File entries only for members with workspace
-- access. resync: the caller is further back than the log reaches, or ahead of it.
create or replace function public.workspace_changes(p_project_id uuid, p_since bigint, p_limit integer default 500)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_head public.workspace_heads%rowtype;
  v_files boolean := private.workspace_role(p_project_id) is not null;
  v_seq bigint;
  v_oldest bigint;
begin
  if private.project_role(p_project_id) is null then
    raise exception 'not_project_member' using errcode = '42501';
  end if;
  select * into v_head from public.workspace_heads h where h.project_id = p_project_id;
  v_seq := coalesce(v_head.seq, 0);
  v_oldest := coalesce(v_head.oldest, 1);
  if p_since is null or p_since < 0 or p_since > v_seq or (p_since < v_seq and p_since + 1 < v_oldest) then
    return jsonb_build_object('head', v_seq, 'oldest', v_oldest, 'resync', true, 'files', v_files, 'events', '[]'::jsonb);
  end if;
  return jsonb_build_object('head', v_seq, 'oldest', v_oldest, 'resync', false, 'files', v_files, 'events', coalesce((
    select jsonb_agg(jsonb_build_object('seq', e.seq, 'op_id', e.op_id, 'kind', e.kind, 'path', e.path, 'from', e.from_path,
      'sha256', e.sha256, 'base', e.base, 'size', e.size, 'info', e.info, 'actor', e.actor, 'at', e.created_at) order by e.seq)
    from (select * from public.workspace_events e
      where e.project_id = p_project_id and e.seq > p_since and (v_files or e.kind not like 'file.%')
      order by e.seq limit greatest(1, least(coalesce(p_limit, 500), 1000))) e), '[]'::jsonb));
end;
$$;

revoke all on function public.sync_put_file(uuid, uuid, text, text, text), public.sync_delete_file(uuid, uuid, text, text),
  public.sync_rename_file(uuid, uuid, text, text, text), public.append_work_event(uuid, uuid, text, jsonb),
  public.workspace_changes(uuid, bigint, integer) from public, anon;
grant execute on function public.sync_put_file(uuid, uuid, text, text, text), public.sync_delete_file(uuid, uuid, text, text),
  public.sync_rename_file(uuid, uuid, text, text, text), public.append_work_event(uuid, uuid, text, jsonb),
  public.workspace_changes(uuid, bigint, integer) to authenticated;
revoke all on function public.commit_workspace_file(uuid, text, text, text), public.delete_workspace_file(uuid, text, text) from public, anon;
grant execute on function public.commit_workspace_file(uuid, text, text, text), public.delete_workspace_file(uuid, text, text) to authenticated;
