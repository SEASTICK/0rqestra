-- 0rqestra Universal Workspace phase 5: Managers coordinate work in one shared project.
--
-- Each person keeps their own Manager and agent tree. What they share is a list of tasks per project:
--
-- * shared_tasks: a task's stable key, title, repository-relative paths, the keys of the tasks it
--   depends on, its status (open, claimed, done, cancelled) and who holds it. Members read it; nobody
--   writes it directly. Only coordination metadata: never prompts, chat, file contents or local paths.
-- * publish_shared_tasks: a Manager's plan publishes its tasks (new ones open; an open task's creator may
--   change it). Dependencies must name tasks of the same project and never form a cycle.
-- * claim_shared_task: atomic (the project row is locked, as acquire_reservation does). Granted only when
--   the task is open, or held by nobody whose claim is still valid, and every task it depends on is done.
--   Otherwise the answer says who holds it, or which dependencies block it and who holds those.
--   A claim is a lease: claim_token, expiry, renewed with renew_task_claim.
-- * resume_task_claim: after a lost connection the app proves the claim is still its own. An expired
--   claim is given back (with a new token, so older copies stop working) only if nobody claimed the task
--   meanwhile; a claim taken over is final ("superseded", with who holds it now).
-- * withdraw_shared_tasks: a start that could not claim everything takes back the tasks it published.
-- * finish_task_claim: done (dependents may now be claimed) or released (open again for anyone).
--   Needs the current token; an expired claim nobody took over may still be finished.
-- * shared_task_view: the compact view a Manager plans from: open and recent tasks, who holds them,
--   what blocks them, and the files reserved right now.
-- * Every change is announced on the project's private briefs topic ("tasks_changed").

create table public.shared_tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.shared_projects (id) on delete cascade,
  key text not null check (key ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$'),
  title text not null default '' check (char_length(title) <= 160),
  paths text[] not null default '{}' check (cardinality(paths) <= 50),
  depends_on text[] not null default '{}' check (cardinality(depends_on) <= 20),
  status text not null default 'open' check (status in ('open', 'claimed', 'done', 'cancelled')),
  created_by uuid not null references auth.users (id) on delete cascade,
  claimed_by uuid references auth.users (id) on delete set null,
  claimed_by_name text check (claimed_by_name is null or char_length(claimed_by_name) <= 80),
  claim_token uuid,
  claim_run_id text check (claim_run_id is null or claim_run_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  claimed_at timestamptz,
  claim_renewed_at timestamptz,
  claim_expires_at timestamptz,
  finished_at timestamptz,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, key),
  check ((status = 'claimed') = (claimed_by is not null and claim_token is not null and claim_expires_at is not null) or status = 'done')
);
create index shared_tasks_open_idx on public.shared_tasks (project_id, status, updated_at desc);
create index shared_tasks_claimed_by_idx on public.shared_tasks (claimed_by);
create index shared_tasks_created_by_idx on public.shared_tasks (created_by);

alter table public.shared_tasks enable row level security;
create policy "Project members read shared tasks" on public.shared_tasks
  for select to authenticated using (private.is_project_member(project_id));
revoke all on public.shared_tasks from anon;
revoke insert, update, delete on public.shared_tasks from authenticated;
-- The claim token is the claimer's secret: members read every column except it.
revoke select on public.shared_tasks from authenticated;
grant select (id, project_id, key, title, paths, depends_on, status, created_by, claimed_by, claimed_by_name, claim_run_id,
  claimed_at, claim_renewed_at, claim_expires_at, finished_at, version, created_at, updated_at) on public.shared_tasks to authenticated;

create trigger shared_tasks_touch before update on public.shared_tasks
  for each row execute function private.touch_updated_at();

create function private.announce_shared_task_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.shared_tasks%rowtype;
begin
  if tg_op = 'DELETE' then v_row := old; else v_row := new; end if;
  perform realtime.send(jsonb_build_object('key', v_row.key, 'status', v_row.status, 'version', v_row.version),
    'tasks_changed', 'teams:' || v_row.project_id::text || ':briefs', true);
  return null;
end;
$$;
revoke all on function private.announce_shared_task_change() from public, anon, authenticated;
create trigger shared_tasks_announce after insert or update or delete on public.shared_tasks
  for each row execute function private.announce_shared_task_change();

create function private.is_task_key(p text) returns boolean
language sql immutable set search_path = '' as $$
  select p is not null and p ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$';
$$;
revoke all on function private.is_task_key(text) from public, anon, authenticated;

-- The caller may change the project (member, not a viewer). Raises otherwise.
create function private.require_project_editor(p_project_id uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if not private.is_project_member(p_project_id) then raise exception 'not_project_member' using errcode = '42501'; end if;
  if private.is_project_viewer(p_project_id) then raise exception 'project_read_only' using errcode = '42501'; end if;
  return v_uid;
end;
$$;
revoke all on function private.require_project_editor(uuid) from public, anon, authenticated;

-- The dependencies of a task that are not done yet, with who holds them. A dependency the same run
-- holds (p_uid, p_run_id) does not block: that run does its tasks in order itself.
create function private.blocking_dependencies(p_project_id uuid, p_depends_on text[], p_uid uuid, p_run_id text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'key', d.key, 'title', coalesce(t.title, ''), 'status', coalesce(t.status, 'missing'),
      'owner', case when t.status = 'claimed' and t.claim_expires_at > now() then coalesce(t.claimed_by_name, 'A teammate') end,
      'user_id', case when t.status = 'claimed' and t.claim_expires_at > now() then t.claimed_by end) order by d.key), '[]'::jsonb)
  from unnest(p_depends_on) as d(key)
  left join public.shared_tasks t on t.project_id = p_project_id and t.key = d.key
  where t.status is distinct from 'done'
    -- coalesce: for an open task (no holder) the comparison is unknown, which must not hide the dependency.
    and not coalesce(t.status = 'claimed' and t.claim_expires_at > now() and t.claimed_by = p_uid and t.claim_run_id = p_run_id, false);
$$;
revoke all on function private.blocking_dependencies(uuid, text[], uuid, text) from public, anon, authenticated;

-- One task as the view shows it (never the token).
create function private.shared_task_json(t public.shared_tasks, p_uid uuid) returns jsonb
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

-- p_tasks: [{ "key": "auth-login", "title": "…", "paths": ["src/auth/"], "depends_on": ["api-schema"] }, …]
create function public.publish_shared_tasks(p_project_id uuid, p_tasks jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_project_editor(p_project_id);
  v_task jsonb;
  v_keys text[] := '{}';
  v_paths text[];
  v_deps text[];
  v_row public.shared_tasks%rowtype;
  v_out jsonb := '[]'::jsonb;
  v_cycle text;
begin
  if jsonb_typeof(p_tasks) <> 'array' or jsonb_array_length(p_tasks) < 1 or jsonb_array_length(p_tasks) > 20 then
    raise exception 'invalid_tasks' using errcode = '22023';
  end if;
  perform 1 from public.shared_projects where id = p_project_id for update;
  for v_task in select * from jsonb_array_elements(p_tasks) loop
    if jsonb_typeof(v_task) <> 'object' or not private.is_task_key(v_task->>'key') or (v_task->>'key') = any (v_keys) then
      raise exception 'invalid_tasks' using errcode = '22023';
    end if;
    select coalesce(array_agg(x), '{}') into v_paths from jsonb_array_elements_text(coalesce(v_task->'paths', '[]'::jsonb)) as x;
    select coalesce(array_agg(distinct x), '{}') into v_deps from jsonb_array_elements_text(coalesce(v_task->'depends_on', '[]'::jsonb)) as x;
    if cardinality(v_paths) > 50 or exists (select 1 from unnest(v_paths) as p where not private.is_repo_path(p))
       or cardinality(v_deps) > 20 or exists (select 1 from unnest(v_deps) as d where not private.is_task_key(d) or d = v_task->>'key') then
      raise exception 'invalid_tasks' using errcode = '22023';
    end if;
    v_keys := v_keys || (v_task->>'key');
    select * into v_row from public.shared_tasks where project_id = p_project_id and key = v_task->>'key' for update;
    if not found then
      insert into public.shared_tasks (project_id, key, title, paths, depends_on, created_by)
      values (p_project_id, v_task->>'key', left(btrim(regexp_replace(coalesce(v_task->>'title', ''), '\s+', ' ', 'g')), 160), v_paths, v_deps, v_uid)
      returning * into v_row;
    elsif v_row.created_by = v_uid and v_row.status in ('open', 'cancelled') then
      -- The creator may change an open task, or publish a withdrawn one again (a retried start).
      update public.shared_tasks
         set title = left(btrim(regexp_replace(coalesce(v_task->>'title', ''), '\s+', ' ', 'g')), 160), paths = v_paths, depends_on = v_deps,
             status = 'open', finished_at = null, version = version + 1
       where id = v_row.id and (status, title, paths, depends_on) is distinct from
             ('open', left(btrim(regexp_replace(coalesce(v_task->>'title', ''), '\s+', ' ', 'g')), 160), v_paths, v_deps)
       returning * into v_row;
      if not found then select * into v_row from public.shared_tasks where project_id = p_project_id and key = v_task->>'key'; end if;
    end if;
    -- Someone else's task, or one already claimed or finished, is left as it is (and returned as it is).
    v_out := v_out || private.shared_task_json(v_row, v_uid);
  end loop;
  -- Every dependency names a task of this project, and following dependencies never comes back.
  if exists (select 1 from public.shared_tasks t, unnest(t.depends_on) d
              where t.project_id = p_project_id and t.key = any (v_keys)
                and not exists (select 1 from public.shared_tasks x where x.project_id = p_project_id and x.key = d)) then
    raise exception 'unknown_dependency' using errcode = '22023';
  end if;
  with recursive walk(start, key, depth) as (
    select t.key, d, 1 from public.shared_tasks t, unnest(t.depends_on) d where t.project_id = p_project_id and t.key = any (v_keys)
    union
    select w.start, d, w.depth + 1 from walk w join public.shared_tasks t on t.project_id = p_project_id and t.key = w.key, unnest(t.depends_on) d
    where w.depth < 100 and w.key <> w.start
  )
  select start into v_cycle from walk where key = start limit 1;
  if v_cycle is not null then raise exception 'dependency_cycle' using errcode = '22023'; end if;
  return jsonb_build_object('status', 'published', 'tasks', v_out, 'server_now', now());
end;
$$;

create function public.claim_shared_task(p_project_id uuid, p_key text, p_run_id text, p_ttl_seconds integer default 120)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_project_editor(p_project_id);
  v_row public.shared_tasks%rowtype;
  v_blocking jsonb;
begin
  if p_run_id is null or p_run_id !~ '^[A-Za-z0-9_-]{1,100}$' then raise exception 'invalid_run_id' using errcode = '22023'; end if;
  if p_ttl_seconds is null or p_ttl_seconds < 30 or p_ttl_seconds > 900 then raise exception 'invalid_ttl' using errcode = '22023'; end if;
  -- One claim decision at a time per project: of two Managers claiming the same task, one wins.
  perform 1 from public.shared_projects where id = p_project_id for update;
  select * into v_row from public.shared_tasks where project_id = p_project_id and key = p_key for update;
  if not found then return jsonb_build_object('status', 'missing', 'server_now', now()); end if;
  if v_row.status in ('done', 'cancelled') then
    return jsonb_build_object('status', 'closed', 'task', private.shared_task_json(v_row, v_uid), 'server_now', now());
  end if;
  if v_row.status = 'claimed' and v_row.claim_expires_at > now() and not (v_row.claimed_by = v_uid and v_row.claim_run_id = p_run_id) then
    return jsonb_build_object('status', 'taken', 'owner', coalesce(v_row.claimed_by_name, 'A teammate'), 'user_id', v_row.claimed_by,
      'mine', v_row.claimed_by = v_uid, 'expires_at', v_row.claim_expires_at, 'task', private.shared_task_json(v_row, v_uid), 'server_now', now());
  end if;
  v_blocking := private.blocking_dependencies(p_project_id, v_row.depends_on, v_uid, p_run_id);
  if jsonb_array_length(v_blocking) > 0 then
    return jsonb_build_object('status', 'blocked', 'blocking', v_blocking, 'task', private.shared_task_json(v_row, v_uid), 'server_now', now());
  end if;
  update public.shared_tasks
     set status = 'claimed', claimed_by = v_uid, claimed_by_name = left(coalesce(private.username_of(v_uid), 'teammate'), 80),
         claim_token = case when claimed_by = v_uid and claim_run_id = p_run_id and claim_expires_at > now() then claim_token else gen_random_uuid() end,
         claim_run_id = p_run_id,
         claimed_at = case when claimed_by = v_uid and claim_run_id = p_run_id and claim_expires_at > now() then claimed_at else now() end,
         claim_renewed_at = now(), claim_expires_at = now() + make_interval(secs => p_ttl_seconds), finished_at = null, version = version + 1
   where id = v_row.id returning * into v_row;
  return jsonb_build_object('status', 'claimed', 'claim_token', v_row.claim_token, 'expires_at', v_row.claim_expires_at,
    'task', private.shared_task_json(v_row, v_uid), 'server_now', now());
end;
$$;

create function public.renew_task_claim(p_project_id uuid, p_key text, p_claim_token uuid, p_ttl_seconds integer default 120)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_project_editor(p_project_id);
  v_row public.shared_tasks%rowtype;
begin
  if p_ttl_seconds is null or p_ttl_seconds < 30 or p_ttl_seconds > 900 then raise exception 'invalid_ttl' using errcode = '22023'; end if;
  update public.shared_tasks
     set claim_renewed_at = now(), claim_expires_at = now() + make_interval(secs => p_ttl_seconds)
   where project_id = p_project_id and key = p_key and status = 'claimed' and claimed_by = v_uid
     and claim_token = p_claim_token and claim_expires_at > now()
  returning * into v_row;
  if not found then return jsonb_build_object('status', 'lost', 'server_now', now()); end if;
  return jsonb_build_object('status', 'renewed', 'expires_at', v_row.claim_expires_at, 'server_now', now());
end;
$$;

create function public.resume_task_claim(p_project_id uuid, p_key text, p_claim_token uuid, p_ttl_seconds integer default 120)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_project_editor(p_project_id);
  v_row public.shared_tasks%rowtype;
begin
  if p_ttl_seconds is null or p_ttl_seconds < 30 or p_ttl_seconds > 900 then raise exception 'invalid_ttl' using errcode = '22023'; end if;
  perform 1 from public.shared_projects where id = p_project_id for update;
  select * into v_row from public.shared_tasks where project_id = p_project_id and key = p_key for update;
  if not found then return jsonb_build_object('status', 'missing', 'server_now', now()); end if;
  -- Taken over (another claimer, or a newer claim of this account), finished or cancelled: final.
  if v_row.claimed_by is distinct from v_uid or v_row.claim_token is distinct from p_claim_token or v_row.status <> 'claimed' then
    return jsonb_build_object('status', 'superseded', 'owner', case when v_row.status = 'claimed' then coalesce(v_row.claimed_by_name, 'A teammate') end,
      'task', private.shared_task_json(v_row, v_uid), 'server_now', now());
  end if;
  if v_row.claim_expires_at > now() then
    update public.shared_tasks set claim_renewed_at = now(), claim_expires_at = now() + make_interval(secs => p_ttl_seconds)
      where id = v_row.id returning * into v_row;
    return jsonb_build_object('status', 'renewed', 'claim_token', v_row.claim_token, 'expires_at', v_row.claim_expires_at, 'server_now', now());
  end if;
  -- Expired, and nobody claimed it meanwhile: given back under a new token.
  update public.shared_tasks
     set claim_token = gen_random_uuid(), claim_renewed_at = now(), claim_expires_at = now() + make_interval(secs => p_ttl_seconds), version = version + 1
   where id = v_row.id returning * into v_row;
  return jsonb_build_object('status', 'resumed', 'claim_token', v_row.claim_token, 'expires_at', v_row.claim_expires_at, 'server_now', now());
end;
$$;

-- p_outcome: done (dependents may now be claimed) or released (open again for anyone).
create function public.finish_task_claim(p_project_id uuid, p_key text, p_claim_token uuid, p_outcome text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_project_editor(p_project_id);
  v_row public.shared_tasks%rowtype;
begin
  if p_outcome not in ('done', 'released') then raise exception 'invalid_outcome' using errcode = '22023'; end if;
  perform 1 from public.shared_projects where id = p_project_id for update;
  select * into v_row from public.shared_tasks where project_id = p_project_id and key = p_key for update;
  if not found or v_row.status <> 'claimed' or v_row.claimed_by is distinct from v_uid or v_row.claim_token is distinct from p_claim_token then
    return jsonb_build_object('status', 'not_owner', 'server_now', now());
  end if;
  if p_outcome = 'done' then
    update public.shared_tasks set status = 'done', claim_token = null, claim_expires_at = null, finished_at = now(), version = version + 1
      where id = v_row.id returning * into v_row;
  else
    update public.shared_tasks set status = 'open', claimed_by = null, claimed_by_name = null, claim_token = null, claim_run_id = null,
           claimed_at = null, claim_renewed_at = null, claim_expires_at = null, version = version + 1
      where id = v_row.id returning * into v_row;
  end if;
  return jsonb_build_object('status', p_outcome, 'task', private.shared_task_json(v_row, v_uid), 'server_now', now());
end;
$$;

-- A start that could not claim everything withdraws the tasks it had just published: the caller's own
-- tasks that are open, or claimed by the caller, become cancelled (they leave the open list).
create function public.withdraw_shared_tasks(p_project_id uuid, p_keys text[])
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_project_editor(p_project_id);
  v_count integer;
begin
  if p_keys is null or cardinality(p_keys) > 20 then raise exception 'invalid_tasks' using errcode = '22023'; end if;
  perform 1 from public.shared_projects where id = p_project_id for update;
  update public.shared_tasks
     set status = 'cancelled', claimed_by = null, claimed_by_name = null, claim_token = null, claim_run_id = null,
         claimed_at = null, claim_renewed_at = null, claim_expires_at = null, finished_at = now(), version = version + 1
   where project_id = p_project_id and key = any (p_keys) and created_by = v_uid
     and (status = 'open' or (status = 'claimed' and claimed_by = v_uid));
  get diagnostics v_count = row_count;
  return jsonb_build_object('status', 'withdrawn', 'count', v_count, 'server_now', now());
end;
$$;

-- What a Manager plans from: open, claimed and recently finished tasks (at most 100), and the files
-- reserved right now (who, which run, until when).
create function public.shared_task_view(p_project_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if not private.is_project_member(p_project_id) then raise exception 'not_project_member' using errcode = '42501'; end if;
  return jsonb_build_object(
    'tasks', coalesce((select jsonb_agg(private.shared_task_json(t, v_uid) order by t.status = 'done', t.updated_at desc)
      from (select * from public.shared_tasks t where t.project_id = p_project_id
              and (t.status in ('open', 'claimed') or t.updated_at > now() - interval '1 day')
            order by t.status = 'done', t.updated_at desc limit 100) t), '[]'::jsonb),
    'reserved', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(r.reserved_by_name, 'A teammate'), 'user_id', r.reserved_by,
        'mine', r.reserved_by = v_uid, 'run_id', r.run_id, 'task', r.summary, 'paths', to_jsonb(r.paths), 'expires_at', r.expires_at) order by r.created_at)
      from public.task_reservations r where r.project_id = p_project_id and r.status = 'active' and r.expires_at > now()), '[]'::jsonb),
    'server_now', now());
end;
$$;

revoke all on function public.publish_shared_tasks(uuid, jsonb), public.claim_shared_task(uuid, text, text, integer),
  public.renew_task_claim(uuid, text, uuid, integer), public.resume_task_claim(uuid, text, uuid, integer),
  public.finish_task_claim(uuid, text, uuid, text), public.withdraw_shared_tasks(uuid, text[]), public.shared_task_view(uuid) from public, anon;
grant execute on function public.publish_shared_tasks(uuid, jsonb), public.claim_shared_task(uuid, text, text, integer),
  public.renew_task_claim(uuid, text, uuid, integer), public.resume_task_claim(uuid, text, uuid, integer),
  public.finish_task_claim(uuid, text, uuid, text), public.withdraw_shared_tasks(uuid, text[]), public.shared_task_view(uuid) to authenticated;
