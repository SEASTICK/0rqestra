-- 0rqestra Lightweight Manager phase 8: multiplayer Manager coordination.
--
-- Builds on the existing coordination (shared_tasks, task_reservations, workspace sync). Three additions, all
-- plain rules in the database (no model calls, no scheduled job):
--
-- 1. Shared task registry, completed (8.2). shared_tasks gets the fields the other teams need to see: the
--    responsible agent (name and role, never a prompt), a short goal, work areas, the verification state
--    (passed, failed, blocked, not_run) and short blockers. Only the holder of a valid claim may change them
--    (update_shared_task_state needs the claim token), so no client changes another person's mission.
--    shared_task_json shows them; the claim token stays secret as before.
--
-- 2. Distributed write fence (8.4, 8.5). Writes to a shared workspace (put, delete, rename) are refused while
--    another person holds an active reservation that covers the path ("path_reserved"). The server is the
--    authority: a client that lost its reservation (expired and taken over) cannot write the files any more,
--    whatever it believes locally. Reservations themselves are unchanged (atomic acquire, lease token rotated
--    on every new grant, so an old token can neither renew nor release).
--
-- 3. Shared project decisions (8.10). A decision shared by the project's members, with versions: who
--    recorded it, what it supersedes, and whether it was revoked. A new version must name the version it
--    replaces; an answer written against an older version is returned as a conflict and never overwrites the
--    newer one. Only the person who recorded a decision, or the project's owner, may revoke it. Private
--    decisions stay on each computer (phase 6) and never come here.
--
-- Safe to run more than once.

-- ---- 1. Shared task registry ----------------------------------------------------------------------------

alter table public.shared_tasks
  add column if not exists agent_name text check (agent_name is null or char_length(agent_name) <= 48),
  add column if not exists agent_role text check (agent_role is null or char_length(agent_role) <= 40),
  add column if not exists goal text not null default '' check (char_length(goal) <= 300),
  add column if not exists areas text[] not null default '{}' check (cardinality(areas) <= 20),
  add column if not exists verification text not null default 'not_run' check (verification in ('passed', 'failed', 'blocked', 'not_run')),
  add column if not exists blockers text[] not null default '{}' check (cardinality(blockers) <= 5);

grant select (agent_name, agent_role, goal, areas, verification, blockers) on public.shared_tasks to authenticated;

create or replace function private.one_line(p text, n integer) returns text
language sql immutable set search_path = '' as $$
  select left(btrim(regexp_replace(coalesce(p, ''), '[[:cntrl:]\s]+', ' ', 'g')), n);
$$;
revoke all on function private.one_line(text, integer) from public, anon, authenticated;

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
    'agent_name', t.agent_name, 'agent_role', t.agent_role, 'goal', t.goal, 'areas', to_jsonb(t.areas),
    'verification', t.verification, 'blockers', to_jsonb(t.blockers),
    'version', t.version, 'updated_at', t.updated_at);
$$;
revoke all on function private.shared_task_json(public.shared_tasks, uuid) from public, anon, authenticated;

-- The holder of a valid claim reports its task's agent, goal, areas, verification and blockers. p_state:
-- { "agent_name", "agent_role", "goal", "areas": [], "verification", "blockers": [] } (every key optional).
-- p_base_version: the version the caller last saw; an older one is refused ("stale") so a late update never
-- replaces a newer one.
create or replace function public.update_shared_task_state(p_project_id uuid, p_key text, p_claim_token uuid, p_base_version bigint, p_state jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_project_editor(p_project_id);
  v_row public.shared_tasks%rowtype;
  v_areas text[];
  v_blockers text[];
begin
  if p_state is null or jsonb_typeof(p_state) <> 'object' then raise exception 'invalid_state' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_object_keys(p_state) k where k not in ('agent_name', 'agent_role', 'goal', 'areas', 'verification', 'blockers')) then
    raise exception 'invalid_state' using errcode = '22023';
  end if;
  if p_state ? 'verification' and (p_state->>'verification') not in ('passed', 'failed', 'blocked', 'not_run') then
    raise exception 'invalid_state' using errcode = '22023';
  end if;
  select * into v_row from public.shared_tasks where project_id = p_project_id and key = p_key for update;
  if not found then raise exception 'unknown_task' using errcode = 'P0002'; end if;
  if v_row.status <> 'claimed' or v_row.claimed_by is distinct from v_uid or v_row.claim_token is distinct from p_claim_token
     or v_row.claim_expires_at <= now() then
    return jsonb_build_object('status', 'not_holder', 'task', private.shared_task_json(v_row, v_uid));
  end if;
  if p_base_version is distinct from v_row.version then
    return jsonb_build_object('status', 'stale', 'task', private.shared_task_json(v_row, v_uid));
  end if;
  if p_state ? 'areas' then
    select coalesce(array_agg(private.one_line(a, 80)) filter (where private.one_line(a, 80) <> ''), '{}') into v_areas
      from jsonb_array_elements_text(case when jsonb_typeof(p_state->'areas') = 'array' then p_state->'areas' else '[]'::jsonb end) a;
    if cardinality(v_areas) > 20 then raise exception 'invalid_state' using errcode = '22023'; end if;
  end if;
  if p_state ? 'blockers' then
    select coalesce(array_agg(private.one_line(b, 160)) filter (where private.one_line(b, 160) <> ''), '{}') into v_blockers
      from jsonb_array_elements_text(case when jsonb_typeof(p_state->'blockers') = 'array' then p_state->'blockers' else '[]'::jsonb end) b;
    if cardinality(v_blockers) > 5 then raise exception 'invalid_state' using errcode = '22023'; end if;
  end if;
  update public.shared_tasks set
      agent_name = case when p_state ? 'agent_name' then nullif(private.one_line(p_state->>'agent_name', 48), '') else agent_name end,
      agent_role = case when p_state ? 'agent_role' then nullif(private.one_line(p_state->>'agent_role', 40), '') else agent_role end,
      goal = case when p_state ? 'goal' then private.one_line(p_state->>'goal', 300) else goal end,
      areas = case when p_state ? 'areas' then v_areas else areas end,
      verification = coalesce(p_state->>'verification', verification),
      blockers = case when p_state ? 'blockers' then v_blockers else blockers end,
      version = version + 1
    where id = v_row.id
    returning * into v_row;
  return jsonb_build_object('status', 'updated', 'task', private.shared_task_json(v_row, v_uid));
end;
$$;
revoke all on function public.update_shared_task_state(uuid, text, uuid, bigint, jsonb) from public, anon;
grant execute on function public.update_shared_task_state(uuid, text, uuid, bigint, jsonb) to authenticated;

-- ---- 2. Distributed write fence -------------------------------------------------------------------------

-- Who else holds an active reservation that covers p_path in the project, or null.
create or replace function private.path_reserved_by_other(p_project_id uuid, p_path text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('user_id', r.reserved_by, 'name', coalesce(r.reserved_by_name, 'A teammate'), 'run_id', r.run_id,
                            'expires_at', r.expires_at)
  from public.task_reservations r
  where r.project_id = p_project_id and r.status = 'active' and r.expires_at > now()
    and r.reserved_by is distinct from auth.uid()
    and exists (select 1 from unnest(r.paths) as theirs where private.paths_overlap(p_path, theirs))
  order by r.created_at
  limit 1;
$$;
revoke all on function private.path_reserved_by_other(uuid, text) from public, anon, authenticated;

create or replace function private.require_unreserved(p_project_id uuid, p_path text) returns void
language plpgsql stable security definer set search_path = '' as $$
declare
  v_holder jsonb := private.path_reserved_by_other(p_project_id, p_path);
begin
  if v_holder is not null then
    raise exception 'path_reserved' using errcode = '55P03', detail = v_holder::text;
  end if;
end;
$$;
revoke all on function private.require_unreserved(uuid, text) from public, anon, authenticated;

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
  -- Phase 8: the server decides who may write a reserved path.
  perform private.require_unreserved(p_project_id, p_path);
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
  perform private.require_unreserved(p_project_id, p_path);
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
  perform private.require_unreserved(p_project_id, p_from);
  perform private.require_unreserved(p_project_id, p_to);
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

-- ---- 3. Shared project decisions ------------------------------------------------------------------------

create table if not exists public.shared_decisions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.shared_projects (id) on delete cascade,
  key text not null check (key ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$'),
  version integer not null check (version >= 1),
  topic text not null check (char_length(topic) between 1 and 200),
  answer text not null check (char_length(answer) between 1 and 600),
  -- The shared tasks the decision concerns (empty: the whole project).
  task_keys text[] not null default '{}' check (cardinality(task_keys) <= 20),
  status text not null default 'active' check (status in ('active', 'superseded', 'revoked')),
  approved_by uuid not null references auth.users (id) on delete cascade,
  approved_by_name text not null default '' check (char_length(approved_by_name) <= 80),
  revoked_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, key, version)
);
create unique index if not exists shared_decisions_one_active_idx on public.shared_decisions (project_id, key) where status = 'active';
create index if not exists shared_decisions_approved_by_idx on public.shared_decisions (approved_by);
create index if not exists shared_decisions_revoked_by_idx on public.shared_decisions (revoked_by);

alter table public.shared_decisions enable row level security;
drop policy if exists "Project members read shared decisions" on public.shared_decisions;
create policy "Project members read shared decisions" on public.shared_decisions
  for select to authenticated using (private.is_project_member(project_id));
revoke all on public.shared_decisions from anon;
revoke insert, update, delete on public.shared_decisions from authenticated;
grant select on public.shared_decisions to authenticated;

drop trigger if exists shared_decisions_touch on public.shared_decisions;
create trigger shared_decisions_touch before update on public.shared_decisions
  for each row execute function private.touch_updated_at();

create or replace function private.announce_shared_decision_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(jsonb_build_object('key', new.key, 'version', new.version, 'status', new.status),
    'decision_changed', 'teams:' || new.project_id::text || ':briefs', true);
  return null;
end;
$$;
revoke all on function private.announce_shared_decision_change() from public, anon, authenticated;
drop trigger if exists shared_decisions_announce on public.shared_decisions;
create trigger shared_decisions_announce after insert or update on public.shared_decisions
  for each row execute function private.announce_shared_decision_change();

create or replace function private.shared_decision_json(d public.shared_decisions) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('key', d.key, 'version', d.version, 'topic', d.topic, 'answer', d.answer, 'task_keys', to_jsonb(d.task_keys),
    'status', d.status, 'approved_by', d.approved_by, 'approved_by_name', d.approved_by_name, 'created_at', d.created_at);
$$;
revoke all on function private.shared_decision_json(public.shared_decisions) from public, anon, authenticated;

-- Records a shared decision. p_base_version: the active version the caller replaces (null for a new key).
-- Answers "recorded", or "conflict" with the active decision when p_base_version is not the active version:
-- the newer decision is never overwritten; the people decide.
create or replace function public.record_shared_decision(p_project_id uuid, p_key text, p_topic text, p_answer text, p_task_keys text[], p_base_version integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_project_editor(p_project_id);
  v_active public.shared_decisions%rowtype;
  v_last integer;
  v_row public.shared_decisions%rowtype;
begin
  if not private.is_task_key(p_key) or private.one_line(p_topic, 200) = '' or private.one_line(p_answer, 600) = ''
     or coalesce(cardinality(p_task_keys), 0) > 20 or exists (select 1 from unnest(coalesce(p_task_keys, '{}')) k where not private.is_task_key(k)) then
    raise exception 'invalid_decision' using errcode = '22023';
  end if;
  perform 1 from public.shared_projects where id = p_project_id for update;
  select * into v_active from public.shared_decisions where project_id = p_project_id and key = p_key and status = 'active';
  if found and p_base_version is distinct from v_active.version then
    return jsonb_build_object('status', 'conflict', 'active', private.shared_decision_json(v_active));
  end if;
  if not found and p_base_version is not null then
    return jsonb_build_object('status', 'conflict', 'active', null);
  end if;
  update public.shared_decisions set status = 'superseded' where id = v_active.id;
  select coalesce(max(version), 0) into v_last from public.shared_decisions where project_id = p_project_id and key = p_key;
  insert into public.shared_decisions (project_id, key, version, topic, answer, task_keys, approved_by, approved_by_name)
    values (p_project_id, p_key, v_last + 1, private.one_line(p_topic, 200), private.one_line(p_answer, 600), coalesce(p_task_keys, '{}'), v_uid,
            left(coalesce(private.username_of(v_uid), 'teammate'), 80))
    returning * into v_row;
  return jsonb_build_object('status', 'recorded', 'decision', private.shared_decision_json(v_row));
end;
$$;

-- Revokes the active version of a decision: only the person who recorded it, or the project's owner.
create or replace function public.revoke_shared_decision(p_project_id uuid, p_key text, p_version integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_project_editor(p_project_id);
  v_row public.shared_decisions%rowtype;
begin
  select * into v_row from public.shared_decisions where project_id = p_project_id and key = p_key and version = p_version for update;
  if not found then raise exception 'unknown_decision' using errcode = 'P0002'; end if;
  if v_row.status <> 'active' then
    return jsonb_build_object('status', 'not_active', 'decision', private.shared_decision_json(v_row));
  end if;
  if v_row.approved_by is distinct from v_uid and private.project_role(p_project_id) is distinct from 'owner' then
    raise exception 'not_decision_owner' using errcode = '42501';
  end if;
  update public.shared_decisions set status = 'revoked', revoked_by = v_uid where id = v_row.id returning * into v_row;
  return jsonb_build_object('status', 'revoked', 'decision', private.shared_decision_json(v_row));
end;
$$;

-- The active decisions of a project (what Managers may rely on), for members.
create or replace function public.shared_decision_view(p_project_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if not private.is_project_member(p_project_id) then raise exception 'not_project_member' using errcode = '42501'; end if;
  return jsonb_build_object('decisions', coalesce((select jsonb_agg(private.shared_decision_json(d) order by d.key)
    from public.shared_decisions d where d.project_id = p_project_id and d.status = 'active'), '[]'::jsonb), 'server_now', now());
end;
$$;

revoke all on function public.record_shared_decision(uuid, text, text, text, text[], integer), public.revoke_shared_decision(uuid, text, integer),
  public.shared_decision_view(uuid) from public, anon;
grant execute on function public.record_shared_decision(uuid, text, text, text, text[], integer), public.revoke_shared_decision(uuid, text, integer),
  public.shared_decision_view(uuid) to authenticated;
