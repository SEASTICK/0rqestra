-- Cloud Execution, prototype (docs/molnkorning.md): a person hands a task to Orqestra, closes the computer, and the
-- result is in their project later. Commercial only, and only for invited testers (billing_testers) until Philip
-- opens it up.
--
--   cloud_runs        one task for the cloud: the goal, the project, the limits, the run's status, its journal (the
--                     Tool Engine's run journal, so another worker can resume it) and its result.
--   cloud_run_events  what the run did, for the person to follow (agents, steps, files), in order.
--   cloud_approvals   a question to the person (install a package, delete a file); the run waits for the answer.
--
-- People start, stop and answer through functions; they read their own rows only (RLS). Workers use the service
-- role: they claim a queued run with SKIP LOCKED and a lease, keep the lease alive while they work, and lose the run
-- to another worker when the lease runs out (a crash): that worker resumes it from the journal. Only the worker that
-- holds the lease may write the run.

create table if not exists public.cloud_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id text not null check (project_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  goal text not null check (length(goal) between 1 and 20000),
  -- A public GitHub repository the worker clones before the agents start (private ones: later, through the broker).
  repo_url text check (repo_url ~ '^https://github\.com/[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$'),
  -- What the person allowed in advance; everything else is asked in cloud_approvals.
  preapproved text[] not null default '{}' check (preapproved <@ array['install', 'command', 'delete', 'browse']::text[]),
  limits jsonb not null default '{}'::jsonb check (jsonb_typeof(limits) = 'object'),
  budget_micros bigint not null check (budget_micros between 1 and 5000000),
  status text not null default 'queued' check (status in ('queued', 'running', 'waiting', 'done', 'blocked', 'limit', 'stopped', 'failed', 'cancelled')),
  stop_requested boolean not null default false,
  attempt integer not null default 0 check (attempt >= 0),
  worker text,
  lease_until timestamptz,
  journal jsonb,
  summary text,
  result jsonb,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists cloud_runs_queue on public.cloud_runs (created_at) where status in ('queued', 'running', 'waiting');
create index if not exists cloud_runs_user on public.cloud_runs (user_id, created_at desc);

create table if not exists public.cloud_run_events (
  id bigint generated always as identity primary key,
  run_id uuid not null references public.cloud_runs (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('agent', 'step', 'text', 'status', 'file', 'preview')),
  data jsonb not null,
  at timestamptz not null default now()
);
create index if not exists cloud_run_events_run on public.cloud_run_events (run_id, id);

create table if not exists public.cloud_approvals (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.cloud_runs (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('install', 'command', 'push', 'github', 'browse', 'delete')),
  agent text not null,
  title text not null,
  detail text not null,
  answer boolean,
  asked_at timestamptz not null default now(),
  answered_at timestamptz
);
create index if not exists cloud_approvals_run on public.cloud_approvals (run_id, asked_at);

-- The operator's settings: how many runs a person may start a day, and whether the cloud takes new runs at all.
create table if not exists private.cloud_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default true,
  runs_per_day integer not null default 10 check (runs_per_day >= 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 10)
);
insert into private.cloud_settings (id) values (true) on conflict do nothing;

alter table public.cloud_runs enable row level security;
alter table public.cloud_run_events enable row level security;
alter table public.cloud_approvals enable row level security;

drop policy if exists cloud_runs_own on public.cloud_runs;
create policy cloud_runs_own on public.cloud_runs for select to authenticated using (user_id = auth.uid());
drop policy if exists cloud_run_events_own on public.cloud_run_events;
create policy cloud_run_events_own on public.cloud_run_events for select to authenticated using (user_id = auth.uid());
drop policy if exists cloud_approvals_own on public.cloud_approvals;
create policy cloud_approvals_own on public.cloud_approvals for select to authenticated using (user_id = auth.uid());

revoke all on public.cloud_runs, public.cloud_run_events, public.cloud_approvals from public, anon, authenticated;
-- The journal and the worker's bookkeeping stay on the server: a person reads the rest of their own runs.
grant select (id, user_id, project_id, goal, repo_url, preapproved, limits, budget_micros, status, stop_requested, attempt, summary, result, created_at, started_at, finished_at, updated_at)
  on public.cloud_runs to authenticated;
grant select on public.cloud_run_events, public.cloud_approvals to authenticated;
revoke all on private.cloud_settings from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- For people (authenticated)

create or replace function public.cloud_run_start(p_project text, p_goal text, p_budget_micros bigint, p_preapproved text[] default '{}', p_repo text default null, p_limits jsonb default '{}'::jsonb)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  s private.cloud_settings;
  run uuid;
begin
  if me is null then raise exception 'not_signed_in' using errcode = '42501'; end if;
  select * into s from private.cloud_settings where id;
  if not coalesce(s.enabled, false) then raise exception 'cloud_off' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.billing_testers where user_id = me) then raise exception 'cloud_testers_only' using errcode = '42501'; end if;
  if not exists (select 1 from public.sync_items where user_id = me and kind = 'project' and id = p_project and not deleted) then
    raise exception 'unknown_project' using errcode = 'P0001';
  end if;
  -- One run at a time per person (also when two starts arrive at once).
  perform pg_advisory_xact_lock(hashtext('cloud_run_start'), hashtext(me::text));
  if exists (select 1 from public.cloud_runs where user_id = me and status in ('queued', 'running', 'waiting')) then
    raise exception 'cloud_busy' using errcode = 'P0001';
  end if;
  if (select count(*) from public.cloud_runs where user_id = me and created_at > now() - interval '1 day') >= s.runs_per_day then
    raise exception 'cloud_daily_limit' using errcode = 'P0001';
  end if;
  -- The run's budget cannot be more than the credits the person has left (the gateway charges the real cost).
  if p_budget_micros > coalesce((select balance_micros from public.billing_accounts where user_id = me), 0) then
    raise exception 'cloud_budget_over_balance' using errcode = 'P0001';
  end if;
  insert into public.cloud_runs (user_id, project_id, goal, repo_url, preapproved, limits, budget_micros)
  values (me, p_project, p_goal, p_repo, coalesce(p_preapproved, '{}'), coalesce(p_limits, '{}'::jsonb), p_budget_micros)
  returning id into run;
  return run;
end $$;

create or replace function public.cloud_run_stop(p_run uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  r public.cloud_runs;
begin
  select * into r from public.cloud_runs where id = p_run and user_id = auth.uid() for update;
  if not found then raise exception 'unknown_run' using errcode = 'P0001'; end if;
  if r.status = 'queued' then
    update public.cloud_runs set status = 'cancelled', finished_at = now(), updated_at = now() where id = p_run;
    return 'cancelled';
  end if;
  if r.status in ('running', 'waiting') then
    update public.cloud_runs set stop_requested = true, updated_at = now() where id = p_run;
    return 'stopping';
  end if;
  return r.status;
end $$;

create or replace function public.cloud_approval_answer(p_approval uuid, p_allow boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.cloud_approvals set answer = p_allow, answered_at = now()
  where id = p_approval and user_id = auth.uid() and answer is null;
  return found;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- For workers (service role)

-- The oldest run that is waiting for a worker, or one whose worker's lease ran out (it is resumed from its journal).
-- A run that has been tried max_attempts times is failed instead of tried again.
create or replace function public.cloud_run_claim(p_worker text, p_lease_seconds integer default 120) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r public.cloud_runs;
  tries integer := (select max_attempts from private.cloud_settings where id);
begin
  update public.cloud_runs set status = 'failed', summary = 'The run stopped unexpectedly too many times.', finished_at = now(), updated_at = now(), worker = null, lease_until = null
  where status in ('running', 'waiting') and lease_until < now() and attempt >= tries;
  select * into r from public.cloud_runs
  where status = 'queued' or (status in ('running', 'waiting') and lease_until < now())
  order by created_at
  limit 1
  for update skip locked;
  if not found then return null; end if;
  if r.stop_requested then
    update public.cloud_runs set status = 'stopped', finished_at = now(), updated_at = now(), worker = null, lease_until = null where id = r.id;
    return null;
  end if;
  update public.cloud_runs
  set status = 'running', worker = p_worker, attempt = attempt + 1, lease_until = now() + make_interval(secs => p_lease_seconds),
      started_at = coalesce(started_at, now()), updated_at = now()
  where id = r.id
  returning * into r;
  return jsonb_build_object('id', r.id, 'user_id', r.user_id, 'project_id', r.project_id, 'goal', r.goal, 'repo_url', r.repo_url,
    'preapproved', to_jsonb(r.preapproved), 'limits', r.limits, 'budget_micros', r.budget_micros, 'attempt', r.attempt, 'journal', r.journal);
end $$;

-- Keeps the lease; answers whether the person asked to stop. null: this worker no longer holds the run.
create or replace function public.cloud_run_heartbeat(p_run uuid, p_worker text, p_lease_seconds integer default 120) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r public.cloud_runs;
begin
  update public.cloud_runs set lease_until = now() + make_interval(secs => p_lease_seconds), updated_at = now()
  where id = p_run and worker = p_worker and status in ('running', 'waiting')
  returning * into r;
  if not found then return null; end if;
  return jsonb_build_object('stop', r.stop_requested);
end $$;

create or replace function public.cloud_run_save(p_run uuid, p_worker text, p_journal jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if octet_length(p_journal::text) > 20000000 then raise exception 'journal_too_large' using errcode = 'P0001'; end if;
  update public.cloud_runs set journal = p_journal, updated_at = now()
  where id = p_run and worker = p_worker and status in ('running', 'waiting');
  return found;
end $$;

create or replace function public.cloud_run_event(p_run uuid, p_worker text, p_kind text, p_data jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  owner uuid;
begin
  select user_id into owner from public.cloud_runs where id = p_run and worker = p_worker and status in ('running', 'waiting');
  if owner is null then return false; end if;
  -- A run keeps its last 5000 events.
  if (select count(*) from public.cloud_run_events where run_id = p_run) >= 5000 then
    delete from public.cloud_run_events where id = (select min(id) from public.cloud_run_events where run_id = p_run);
  end if;
  insert into public.cloud_run_events (run_id, user_id, kind, data) values (p_run, owner, p_kind, p_data);
  return true;
end $$;

-- Asks the person; the run shows as waiting until the worker reads the answer (cloud_run_answer).
create or replace function public.cloud_run_ask(p_run uuid, p_worker text, p_kind text, p_agent text, p_title text, p_detail text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  owner uuid;
  q uuid;
begin
  select user_id into owner from public.cloud_runs where id = p_run and worker = p_worker and status in ('running', 'waiting');
  if owner is null then raise exception 'not_your_run' using errcode = '42501'; end if;
  insert into public.cloud_approvals (run_id, user_id, kind, agent, title, detail)
  values (p_run, owner, p_kind, left(p_agent, 80), left(p_title, 300), left(p_detail, 4000)) returning id into q;
  update public.cloud_runs set status = 'waiting', updated_at = now() where id = p_run;
  return q;
end $$;

-- The answer, once there is one (null until then). Reading an answer puts the run back to running. p_give_up: the
-- worker waited long enough; an unanswered question is closed with no.
create or replace function public.cloud_run_answer(p_run uuid, p_worker text, p_approval uuid, p_give_up boolean default false) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  a boolean;
begin
  if not exists (select 1 from public.cloud_runs where id = p_run and worker = p_worker) then raise exception 'not_your_run' using errcode = '42501'; end if;
  if p_give_up then
    update public.cloud_approvals set answer = false, answered_at = now() where id = p_approval and run_id = p_run and answer is null;
  end if;
  select answer into a from public.cloud_approvals where id = p_approval and run_id = p_run;
  if a is not null then
    update public.cloud_runs set status = 'running', updated_at = now() where id = p_run and status = 'waiting'
      and not exists (select 1 from public.cloud_approvals where run_id = p_run and answer is null);
  end if;
  return a;
end $$;

create or replace function public.cloud_run_finish(p_run uuid, p_worker text, p_status text, p_summary text, p_result jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  mine boolean;
begin
  if p_status not in ('done', 'blocked', 'limit', 'stopped', 'failed') then raise exception 'bad_status' using errcode = 'P0001'; end if;
  update public.cloud_runs set status = p_status, summary = left(p_summary, 20000), result = p_result, finished_at = now(), updated_at = now(),
    worker = null, lease_until = null
  where id = p_run and worker = p_worker and status in ('running', 'waiting');
  mine := found;
  -- Unanswered questions are closed with no.
  if mine then
    update public.cloud_approvals set answer = false, answered_at = now() where run_id = p_run and answer is null;
  end if;
  return mine;
end $$;

revoke all on function public.cloud_run_start(text, text, bigint, text[], text, jsonb) from public, anon;
revoke all on function public.cloud_run_stop(uuid) from public, anon;
revoke all on function public.cloud_approval_answer(uuid, boolean) from public, anon;
grant execute on function public.cloud_run_start(text, text, bigint, text[], text, jsonb) to authenticated;
grant execute on function public.cloud_run_stop(uuid) to authenticated;
grant execute on function public.cloud_approval_answer(uuid, boolean) to authenticated;

revoke all on function public.cloud_run_claim(text, integer) from public, anon, authenticated;
revoke all on function public.cloud_run_heartbeat(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.cloud_run_save(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.cloud_run_event(uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.cloud_run_ask(uuid, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.cloud_run_answer(uuid, text, uuid, boolean) from public, anon, authenticated;
revoke all on function public.cloud_run_finish(uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.cloud_run_claim(text, integer) to service_role;
grant execute on function public.cloud_run_heartbeat(uuid, text, integer) to service_role;
grant execute on function public.cloud_run_save(uuid, text, jsonb) to service_role;
grant execute on function public.cloud_run_event(uuid, text, text, jsonb) to service_role;
grant execute on function public.cloud_run_ask(uuid, text, text, text, text, text) to service_role;
grant execute on function public.cloud_run_answer(uuid, text, uuid, boolean) to service_role;
grant execute on function public.cloud_run_finish(uuid, text, text, text, jsonb) to service_role;
