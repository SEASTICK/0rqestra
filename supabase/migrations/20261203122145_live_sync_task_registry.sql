-- 0rqestra Live Sync, phase 3 (Manager Bridge): a shared task register, overlap checks before work
-- is assigned, and a safe way to resume a reservation after a lost connection.
--
-- * task_registry: per shared project, the planned and active tasks of every member's Manager. Only
--   what coordination needs: run and task ids, the owner, a short title, the status, the task's
--   repository-relative files and folders, and its work areas (short labels such as a product or a
--   folder). Never prompts, chat, file contents or local paths. Members read it; nobody writes it
--   directly. Viewers cannot register work (the existing deny_viewer_writes trigger).
-- * register_planned_work: the Manager's plan is registered as "planned" before it is assigned. The
--   answer says which of its files a teammate has reserved right now (blocking: the existing
--   reservation rules) and which files or work areas overlap other planned or active tasks
--   (warnings, with that task and its owner). Nothing is reserved here: Start still goes through
--   acquire_reservation, which stays the one atomic, all-or-nothing gate.
-- * set_registry_status: the owner's app moves its tasks to waiting, done, failed or stopped.
-- * The reservation functions are not changed. Triggers on task_reservations keep the register in
--   step: a granted reservation makes the run's tasks active with the lease's expiry, a renewal
--   extends it, a release ends what is still active. When a client disappears, its active tasks
--   expire with its lease.
-- * resume_reservation: after a reconnect the app proves it still owns its reservation before work
--   continues. A lease that is still valid is simply renewed. An expired one is given back (with a
--   new lease token, so any older copy of the token stops working) only if no other reservation
--   overlapping its paths was made after it was last confirmed, and none overlaps now. Otherwise the
--   answer is "superseded" with who took over, and the app stops writing.
-- * Every register change is announced on the project's private briefs topic ("registry_changed").

create table public.task_registry (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.shared_projects (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  owner_name text check (owner_name is null or char_length(owner_name) <= 80),
  run_id text not null check (run_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  task_id text not null check (task_id ~ '^[A-Za-z0-9_-]{1,40}$'),
  title text not null default '' check (char_length(title) <= 160),
  status text not null check (status in ('planned', 'waiting', 'active', 'done', 'failed', 'stopped')),
  paths text[] not null default '{}' check (cardinality(paths) <= 50),
  areas text[] not null default '{}' check (cardinality(areas) <= 12),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null,
  unique (project_id, owner_id, run_id, task_id)
);
create index task_registry_open_idx on public.task_registry (project_id, status, expires_at);
create index task_registry_owner_idx on public.task_registry (owner_id);

alter table public.task_registry enable row level security;
create policy "Project members read the task register" on public.task_registry
  for select to authenticated using (private.is_project_member(project_id));
revoke all on public.task_registry from anon;
revoke insert, update, delete on public.task_registry from authenticated;
grant select on public.task_registry to authenticated;

create trigger task_registry_no_viewers before insert or update on public.task_registry
  for each row execute function private.deny_viewer_writes();
create trigger task_registry_touch before update on public.task_registry
  for each row execute function private.touch_updated_at();

create function private.announce_registry_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.task_registry%rowtype;
begin
  if tg_op = 'DELETE' then v_row := old; else v_row := new; end if;
  perform realtime.send(
    jsonb_build_object('run_id', v_row.run_id, 'status', v_row.status),
    'registry_changed',
    'teams:' || v_row.project_id::text || ':briefs',
    true
  );
  return null;
end;
$$;
revoke all on function private.announce_registry_change() from public, anon, authenticated;
create trigger task_registry_announce after insert or update or delete on public.task_registry
  for each row execute function private.announce_registry_change();

-- A work area label: lower case, short, no control characters.
create function private.is_area(p text) returns boolean
language sql immutable set search_path = '' as $$
  select p is not null and p ~ '^[a-z0-9][a-z0-9 _./:-]{0,79}$';
$$;
revoke all on function private.is_area(text) from public, anon, authenticated;

-- Active, unexpired reservations that overlap the paths, except the caller's own for this run (a
-- retry of the same start is not a conflict). Same shape as private.reservation_conflicts.
create function private.reservation_conflicts_for_run(p_project_id uuid, p_paths text[], p_uid uuid, p_run_id text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(c), '[]'::jsonb) from (
    select r.id as reservation_id, r.reserved_by as user_id, coalesce(r.reserved_by_name, 'A teammate') as name,
           r.summary as task, r.run_id, r.branch,
           (select jsonb_agg(distinct jsonb_build_object('yours', mine, 'theirs', theirs))
              from unnest(p_paths) as mine, unnest(r.paths) as theirs
              where private.paths_overlap(mine, theirs)) as overlaps
    from public.task_reservations r
    where r.project_id = p_project_id and r.status = 'active' and r.expires_at > now()
      and not (r.reserved_by = p_uid and r.run_id = p_run_id)
      and exists (select 1 from unnest(p_paths) as mine, unnest(r.paths) as theirs where private.paths_overlap(mine, theirs))
  ) as c;
$$;
revoke all on function private.reservation_conflicts_for_run(uuid, text[], uuid, text) from public, anon, authenticated;

-- Possible overlaps between the caller's tasks of one run and every other open task in the register
-- (planned, waiting or active, not expired; the caller's other runs included). Files and folders
-- overlap by the reservation rules; work areas overlap when a label is the same.
create function private.registry_overlaps(p_project_id uuid, p_uid uuid, p_run_id text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(w order by w->>'task_id', w->>'kind'), '[]'::jsonb) from (
    select jsonb_build_object(
             'kind', k.kind,
             'task_id', mine.task_id,
             'other', jsonb_build_object('user_id', o.owner_id, 'name', coalesce(o.owner_name, 'A teammate'), 'run_id', o.run_id,
                                         'task_id', o.task_id, 'title', o.title, 'status', o.status, 'yours', o.owner_id = p_uid),
             'overlaps', k.overlaps) as w
    from public.task_registry mine
    join public.task_registry o on o.project_id = mine.project_id
      and not (o.owner_id = p_uid and o.run_id = p_run_id)
      and o.status in ('planned', 'waiting', 'active') and o.expires_at > now()
    cross join lateral (
      select 'file' as kind,
             (select jsonb_agg(distinct jsonb_build_object('yours', a, 'theirs', b))
                from unnest(mine.paths) as a, unnest(o.paths) as b where private.paths_overlap(a, b)) as overlaps
      union all
      select 'area',
             (select jsonb_agg(distinct jsonb_build_object('yours', a, 'theirs', a))
                from unnest(mine.areas) as a where a = any (o.areas))
    ) as k
    where mine.project_id = p_project_id and mine.owner_id = p_uid and mine.run_id = p_run_id
      and k.overlaps is not null
  ) as x;
$$;
revoke all on function private.registry_overlaps(uuid, uuid, text) from public, anon, authenticated;

-- p_tasks: [{ "id": "t1", "title": "…", "paths": ["src/a.ts"], "areas": ["folder:src/auth"] }, …]
create function public.register_planned_work(p_project_id uuid, p_run_id text, p_tasks jsonb, p_ttl_seconds integer default 3600)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_name text;
  v_task jsonb;
  v_ids text[] := '{}';
  v_paths text[];
  v_areas text[];
  v_all text[] := '{}';
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if not private.is_project_member(p_project_id) then raise exception 'not_project_member' using errcode = '42501'; end if;
  if private.is_project_viewer(p_project_id) then
    raise exception 'You can view this project but not change it. Ask the owner for editor access.' using errcode = '42501';
  end if;
  if p_run_id is null or p_run_id !~ '^[A-Za-z0-9_-]{1,100}$' then raise exception 'invalid_run_id' using errcode = '22023'; end if;
  if p_ttl_seconds is null or p_ttl_seconds < 60 or p_ttl_seconds > 86400 then raise exception 'invalid_ttl' using errcode = '22023'; end if;
  if jsonb_typeof(p_tasks) <> 'array' or jsonb_array_length(p_tasks) < 1 or jsonb_array_length(p_tasks) > 20 then
    raise exception 'invalid_tasks' using errcode = '22023';
  end if;

  -- The same name the reservations show (the account's username).
  v_name := coalesce(private.username_of(v_uid), 'teammate');

  for v_task in select * from jsonb_array_elements(p_tasks) loop
    if jsonb_typeof(v_task) <> 'object' or coalesce(v_task->>'id', '') !~ '^[A-Za-z0-9_-]{1,40}$' or (v_task->>'id') = any (v_ids) then
      raise exception 'invalid_tasks' using errcode = '22023';
    end if;
    select coalesce(array_agg(x), '{}') into v_paths from jsonb_array_elements_text(coalesce(v_task->'paths', '[]'::jsonb)) as x;
    select coalesce(array_agg(lower(x)), '{}') into v_areas from jsonb_array_elements_text(coalesce(v_task->'areas', '[]'::jsonb)) as x;
    if cardinality(v_paths) > 50 or exists (select 1 from unnest(v_paths) as p where not private.is_repo_path(p))
       or cardinality(v_areas) > 12 or exists (select 1 from unnest(v_areas) as a where not private.is_area(a)) then
      raise exception 'invalid_tasks' using errcode = '22023';
    end if;
    v_ids := v_ids || (v_task->>'id');
    v_all := v_all || v_paths;
    insert into public.task_registry (project_id, owner_id, owner_name, run_id, task_id, title, status, paths, areas, expires_at)
    values (p_project_id, v_uid, left(v_name, 80), p_run_id, v_task->>'id',
            left(btrim(regexp_replace(coalesce(v_task->>'title', ''), '\s+', ' ', 'g')), 160), 'planned', v_paths, v_areas,
            now() + make_interval(secs => p_ttl_seconds))
    on conflict (project_id, owner_id, run_id, task_id) do update
      set title = excluded.title, paths = excluded.paths, areas = excluded.areas,
          -- A task that already started keeps its status and its lease's expiry.
          expires_at = case when public.task_registry.status = 'active' then public.task_registry.expires_at else excluded.expires_at end,
          status = case when public.task_registry.status in ('active', 'waiting') then public.task_registry.status else 'planned' end;
  end loop;
  -- Tasks no longer in the plan leave the register (only while they have not started).
  delete from public.task_registry
    where project_id = p_project_id and owner_id = v_uid and run_id = p_run_id
      and status in ('planned', 'waiting') and not (task_id = any (v_ids));

  return jsonb_build_object(
    'status', 'registered',
    'blocking', case when cardinality(v_all) > 0 then private.reservation_conflicts_for_run(p_project_id, v_all, v_uid, p_run_id) else '[]'::jsonb end,
    'warnings', private.registry_overlaps(p_project_id, v_uid, p_run_id),
    'server_now', now());
end;
$$;

-- The owner's app moves its own tasks along. p_task_ids null: every task of the run.
create function public.set_registry_status(p_project_id uuid, p_run_id text, p_status text, p_task_ids text[] default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_count integer;
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if not private.is_project_member(p_project_id) then raise exception 'not_project_member' using errcode = '42501'; end if;
  if p_status not in ('waiting', 'done', 'failed', 'stopped') then raise exception 'invalid_status' using errcode = '22023'; end if;
  update public.task_registry
     set status = p_status,
         -- Finished tasks leave the open register at once; a waiting one stays visible for an hour.
         expires_at = case when p_status = 'waiting' then greatest(expires_at, now() + interval '1 hour') else now() end
   where project_id = p_project_id and owner_id = auth.uid() and run_id = p_run_id
     and (p_task_ids is null or task_id = any (p_task_ids))
     and status <> p_status
     -- A waiting mark never overrides a task that already holds its reservation.
     and not (p_status = 'waiting' and status = 'active');
  get diagnostics v_count = row_count;
  return jsonb_build_object('status', 'updated', 'count', v_count);
end;
$$;

revoke all on function public.register_planned_work(uuid, text, jsonb, integer), public.set_registry_status(uuid, text, text, text[]) from public, anon;
grant execute on function public.register_planned_work(uuid, text, jsonb, integer), public.set_registry_status(uuid, text, text, text[]) to authenticated;

-- Keeps the register in step with the existing reservations (acquire, renew, release, expiry).
create function private.registry_follow_reservation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'active' and (tg_op = 'INSERT' or old.status <> 'active' or old.expires_at is distinct from new.expires_at) then
    update public.task_registry set status = 'active', expires_at = new.expires_at
      where project_id = new.project_id and owner_id = new.reserved_by and run_id = new.run_id
        and status in ('planned', 'waiting', 'active');
    -- A run that was never registered (a retry, a direct request) still shows as one active entry.
    if not found and not exists (select 1 from public.task_registry
                                  where project_id = new.project_id and owner_id = new.reserved_by and run_id = new.run_id) then
      insert into public.task_registry (project_id, owner_id, owner_name, run_id, task_id, title, status, paths, expires_at)
      values (new.project_id, new.reserved_by, new.reserved_by_name, new.run_id, 'run', left(coalesce(new.summary, ''), 160), 'active',
              new.paths[1:50], new.expires_at)
      on conflict (project_id, owner_id, run_id, task_id) do nothing;
    end if;
  elsif new.status = 'released' and tg_op = 'UPDATE' and old.status = 'active' then
    -- The app normally records done / failed / stopped first; whatever is still active ends now.
    update public.task_registry set status = 'stopped', expires_at = now()
      where project_id = new.project_id and owner_id = new.reserved_by and run_id = new.run_id and status = 'active';
  end if;
  return null;
end;
$$;
revoke all on function private.registry_follow_reservation() from public, anon, authenticated;
create trigger task_reservations_registry after insert or update on public.task_reservations
  for each row execute function private.registry_follow_reservation();

create function public.resume_reservation(p_reservation_id uuid, p_lease_token uuid, p_ttl_seconds integer default 120)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_project uuid;
  v_row public.task_reservations%rowtype;
  v_since timestamptz;
  v_taken jsonb;
  v_conflicts jsonb;
begin
  if v_uid is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if p_ttl_seconds is null or p_ttl_seconds < 30 or p_ttl_seconds > 900 then raise exception 'invalid_ttl' using errcode = '22023'; end if;
  select project_id into v_project from public.task_reservations where id = p_reservation_id;
  if v_project is null then return jsonb_build_object('status', 'not_owner', 'server_now', now()); end if;
  -- The same lock as acquire_reservation: no acquisition can slip in between the checks below.
  perform 1 from public.shared_projects where id = v_project for update;
  select * into v_row from public.task_reservations where id = p_reservation_id for update;
  if v_row.reserved_by <> v_uid or v_row.lease_token is distinct from p_lease_token then
    return jsonb_build_object('status', 'not_owner', 'server_now', now());
  end if;
  if not private.is_project_member(v_project) then raise exception 'not_project_member' using errcode = '42501'; end if;
  if v_row.status = 'released' then return jsonb_build_object('status', 'released', 'server_now', now()); end if;

  if v_row.status = 'active' and v_row.expires_at > now() then
    update public.task_reservations set expires_at = now() + make_interval(secs => p_ttl_seconds), renewed_at = now()
      where id = v_row.id returning * into v_row;
    return jsonb_build_object('status', 'renewed', 'reservation_id', v_row.id, 'lease_token', v_row.lease_token,
      'paths', to_jsonb(v_row.paths), 'expires_at', v_row.expires_at, 'server_now', now());
  end if;

  update public.task_reservations set status = 'expired'
    where project_id = v_project and status = 'active' and expires_at <= now();

  -- Anything overlapping that was reserved after this lease was last confirmed means someone else
  -- may have changed these files in the meantime, even if they are free again now.
  v_since := coalesce(v_row.renewed_at, v_row.created_at);
  select coalesce(jsonb_agg(c), '[]'::jsonb) into v_taken from (
    select r.id as reservation_id, r.reserved_by as user_id, coalesce(r.reserved_by_name, 'A teammate') as name,
           r.summary as task, r.run_id, r.branch, r.status,
           (select jsonb_agg(distinct jsonb_build_object('yours', mine, 'theirs', theirs))
              from unnest(v_row.paths) as mine, unnest(r.paths) as theirs where private.paths_overlap(mine, theirs)) as overlaps
    from public.task_reservations r
    where r.project_id = v_project and r.id <> v_row.id and r.created_at >= v_since
      and exists (select 1 from unnest(v_row.paths) as mine, unnest(r.paths) as theirs where private.paths_overlap(mine, theirs))
  ) as c;
  if jsonb_array_length(v_taken) > 0 then
    update public.task_reservations set status = 'expired' where id = v_row.id and status = 'active';
    return jsonb_build_object('status', 'superseded', 'conflicts', v_taken, 'server_now', now());
  end if;
  v_conflicts := private.reservation_conflicts(v_project, v_row.paths, v_row.id);
  if jsonb_array_length(v_conflicts) > 0 then
    return jsonb_build_object('status', 'superseded', 'conflicts', v_conflicts, 'server_now', now());
  end if;

  begin
    update public.task_reservations
       set status = 'active', lease_token = gen_random_uuid(), expires_at = now() + make_interval(secs => p_ttl_seconds),
           renewed_at = now(), released_at = null
     where id = v_row.id returning * into v_row;
  exception when unique_violation then
    -- The same run already holds a newer reservation (another session of this account).
    return jsonb_build_object('status', 'superseded', 'conflicts', '[]'::jsonb, 'server_now', now());
  end;
  return jsonb_build_object('status', 'resumed', 'reservation_id', v_row.id, 'lease_token', v_row.lease_token,
    'paths', to_jsonb(v_row.paths), 'expires_at', v_row.expires_at, 'server_now', now());
end;
$$;
revoke all on function public.resume_reservation(uuid, uuid, integer) from public, anon;
grant execute on function public.resume_reservation(uuid, uuid, integer) to authenticated;
