-- Orqestra AI, second step (docs/orqestra-ai.md). Not applied to any project yet.
--
-- 1. Follow-up that hides nothing: the real cost to Orqestra is kept even when it is more than was held (the person
--    is still charged at most what was held), a request settled with incomplete token counts is marked estimated,
--    and a refusal from the AI company is recorded with its HTTP status instead of being assumed free.
-- 2. Cost per agent and task: each request may name the agent and the task it was for.
-- 3. A shared budget for a shared project: the team owner sets how much Orqestra AI the project may use in a month;
--    every member's requests for that project count against it.
--
-- Lock order stays the same everywhere: the person's account, then the project budget, then Orqestra's month, then
-- the hold.

alter table public.gateway_holds
  add column agent text check (agent is null or agent ~ '^[A-Za-z0-9 ._-]{1,60}$'),
  add column task text check (task is null or task ~ '^[A-Za-z0-9._:-]{1,80}$'),
  add column project_budget uuid references public.shared_projects (id) on delete set null;

alter table public.ai_usage
  add column held_provider_micros bigint not null default 0 check (held_provider_micros >= 0),
  add column provider_status integer check (provider_status is null or provider_status between 100 and 599),
  add column agent text check (agent is null or agent ~ '^[A-Za-z0-9 ._-]{1,60}$'),
  add column task text check (task is null or task ~ '^[A-Za-z0-9._:-]{1,80}$');
grant select (agent, task) on public.ai_usage to authenticated;
drop index public.ai_usage_followup;
create index ai_usage_followup on public.ai_usage (created_at desc)
  where cost_estimated or outcome = 'failed' or provider_cost_micros > held_provider_micros;
create index ai_usage_project on public.ai_usage (project_id, created_at desc) where project_id is not null;

create table public.project_ai_budgets (
  project_id uuid primary key references public.shared_projects (id) on delete cascade,
  budget_micros bigint not null check (budget_micros between 0 and 100000000000),
  -- Held and charged this month for the project, by every member.
  spent_micros bigint not null default 0 check (spent_micros >= 0),
  period_start timestamptz not null default date_trunc('month', now()),
  set_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.project_ai_budgets enable row level security;
create policy project_ai_budgets_members on public.project_ai_budgets for select to authenticated using (
  exists (select 1 from public.shared_projects sp join public.team_members tm on tm.team_id = sp.team_id
          where sp.id = project_id and tm.user_id = (select auth.uid())));
grant select on public.project_ai_budgets to authenticated;

-- The project budget a request counts against: only a shared project the person is a member of, with a budget.
create function public.gateway_project_budget(p_user uuid, p_project text) returns uuid
language sql stable security definer set search_path = '' as $$
  select b.project_id from public.project_ai_budgets b
    join public.shared_projects sp on sp.id = b.project_id
    join public.team_members tm on tm.team_id = sp.team_id and tm.user_id = p_user
  where p_project ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and b.project_id = p_project::uuid
$$;

-- Locks a project budget (lock step 1b) and starts a new month in it.
create function public.gateway_lock_project_budget(p_project uuid) returns public.project_ai_budgets
language plpgsql security definer set search_path = '' as $$
declare
  b public.project_ai_budgets;
begin
  select * into b from public.project_ai_budgets where project_id = p_project for update;
  if found and b.period_start < date_trunc('month', now()) then
    update public.project_ai_budgets set spent_micros = 0, period_start = date_trunc('month', now()), updated_at = now()
      where project_id = p_project returning * into b;
  end if;
  return b;
end $$;

-- Closes a hold once. ok and cancelled: the person pays what was charged, never more than was held. Orqestra's month
-- always counts the real cost, also above what was held (follow-up lists those). failed: the AI company refused with
-- p_status; nothing is charged, nothing counted, and it is recorded so the invoice can confirm it was free. unknown
-- and expired: free for the person, the most it could have cost stays counted. p_estimated: the token counts were
-- incomplete and partly estimated.
create function public.gateway_close_hold(p_hold uuid, p_outcome text, p_input integer, p_output integer, p_cache_read integer,
  p_cache_write integer, p_provider_cost bigint, p_charged bigint, p_estimated boolean, p_status integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  h public.gateway_holds;
  b public.project_ai_budgets;
  cost bigint;
  charge bigint;
  estimated boolean := p_outcome in ('unknown', 'cancelled', 'expired') or coalesce(p_estimated, false);
begin
  select * into h from public.gateway_holds where id = p_hold;
  if h.project_budget is not null then b := public.gateway_lock_project_budget(h.project_budget); end if;   -- lock step 1b
  perform public.gateway_spend_row(h.period_start);                                                       -- lock step 2
  select * into h from public.gateway_holds where id = p_hold for update;                                  -- lock step 3
  if h.settled_at is not null then
    return jsonb_build_object('settled', false, 'outcome', h.outcome);
  end if;
  charge := case when p_outcome in ('ok', 'cancelled') then least(greatest(p_charged, 0), h.held_micros) else 0 end;
  cost := case when p_outcome in ('ok', 'cancelled') then greatest(p_provider_cost, 0) when p_outcome = 'failed' then 0 else h.held_provider_micros end;
  update public.gateway_holds set settled_at = now(), outcome = p_outcome where id = p_hold;
  update public.gateway_spend
    set provider_micros = greatest(0, provider_micros - h.held_provider_micros + cost),
        free_micros = case when h.plan = 'free' then greatest(0, free_micros - h.held_provider_micros + cost) else free_micros end
    where period = h.period_start::date;
  update public.billing_accounts
    set balance_micros = balance_micros + (h.held_micros - charge),
        spent_micros = greatest(0, spent_micros - (h.held_micros - charge)),
        updated_at = now()
    where user_id = h.user_id and period_start = h.period_start;
  if h.project_budget is not null then
    update public.project_ai_budgets set spent_micros = greatest(0, spent_micros - (h.held_micros - charge)), updated_at = now()
      where project_id = h.project_budget and period_start = h.period_start;
  end if;
  insert into public.ai_usage (hold_id, user_id, project_id, provider, model, input_tokens, output_tokens, cache_read_tokens,
    cache_write_tokens, provider_cost_micros, held_provider_micros, cost_estimated, charged_micros, outcome, provider_status, agent, task)
  values (p_hold, h.user_id, h.project_id, h.provider, h.model, coalesce(p_input, 0), coalesce(p_output, 0), coalesce(p_cache_read, 0),
    coalesce(p_cache_write, 0), cost, h.held_provider_micros, estimated, charge, p_outcome, p_status, h.agent, h.task);
  return jsonb_build_object('settled', true, 'charged_micros', charge, 'provider_cost_micros', cost, 'over_hold', cost > h.held_provider_micros);
end $$;

create or replace function public.gateway_account(p_user uuid) returns public.billing_accounts
language plpgsql security definer set search_path = '' as $$
declare
  a public.billing_accounts;
  stale uuid;
begin
  insert into public.billing_accounts (user_id, balance_micros)
    select p_user, p.monthly_micros from public.billing_plans p where p.id = 'free'
    on conflict (user_id) do nothing;
  select * into a from public.billing_accounts where user_id = p_user for update;
  for stale in select id from public.gateway_holds
      where user_id = p_user and settled_at is null and created_at < now() - interval '15 minutes' order by created_at loop
    perform public.gateway_close_hold(stale, 'expired', 0, 0, 0, 0, 0, 0, true, null);
  end loop;
  if a.period_start < date_trunc('month', now()) then
    update public.billing_accounts b
      set balance_micros = p.monthly_micros, spent_micros = 0, period_start = date_trunc('month', now()), updated_at = now()
      from public.billing_plans p
      where b.user_id = p_user and p.id = b.plan;
  end if;
  select * into a from public.billing_accounts where user_id = p_user;
  return a;
end $$;

drop function public.gateway_close_hold(uuid, text, integer, integer, integer, integer, bigint, bigint);
drop function public.gateway_reserve(uuid, text, text, text, bigint, bigint);
drop function public.gateway_settle(uuid, text, integer, integer, integer, integer, bigint, bigint);

-- As before, plus the agent and task the request is for, and the project's shared budget (project_budget).
create function public.gateway_reserve(p_user uuid, p_provider text, p_model text, p_project text, p_micros bigint, p_provider_micros bigint,
  p_agent text default null, p_task text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.billing_accounts;
  p public.billing_plans;
  l public.gateway_limits;
  s public.gateway_spend;
  pb uuid;
  b public.project_ai_budgets;
  hold uuid;
  refuse text;
begin
  if p_micros is null or p_micros < 0 or p_micros > 1000000000 or p_provider_micros is null or p_provider_micros < 0 or p_provider_micros > p_micros then
    raise exception 'invalid_amount' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user and u.email_confirmed_at is not null) then
    return jsonb_build_object('ok', false, 'reason', 'unconfirmed');
  end if;
  a := public.gateway_account(p_user);                                   -- lock step 1
  select * into p from public.billing_plans where id = a.plan;
  if (select count(*) from public.gateway_holds where user_id = p_user and created_at > now() - interval '1 minute') >= p.requests_per_minute then
    refuse := 'rate_limited';
  elsif (select count(*) from public.gateway_holds where user_id = p_user and settled_at is null) >= p.max_open_requests then
    refuse := 'too_many_open';
  elsif a.balance_micros < p_micros then
    refuse := 'no_credits';
  elsif a.budget_micros is not null and a.spent_micros + p_micros > a.budget_micros then
    refuse := 'budget';
  end if;
  if refuse is null then
    pb := public.gateway_project_budget(p_user, p_project);
    if pb is not null then
      b := public.gateway_lock_project_budget(pb);                       -- lock step 1b
      if b.spent_micros + p_micros > b.budget_micros then refuse := 'project_budget'; end if;
    end if;
  end if;
  if refuse is null then
    s := public.gateway_spend_row(a.period_start);                       -- lock step 2
    select * into l from public.gateway_limits;
    if s.provider_micros + p_provider_micros > l.monthly_cap_micros then
      refuse := 'service_cap';
    elsif a.plan = 'free' and s.free_micros + p_provider_micros > l.free_cap_micros then
      refuse := 'free_cap';
    end if;
  end if;
  if refuse is not null then
    return jsonb_build_object('ok', false, 'reason', refuse, 'balance_micros', a.balance_micros, 'plan', a.plan);
  end if;
  update public.gateway_spend
    set provider_micros = provider_micros + p_provider_micros,
        free_micros = free_micros + case when a.plan = 'free' then p_provider_micros else 0 end
    where period = a.period_start::date;
  if pb is not null then
    update public.project_ai_budgets set spent_micros = spent_micros + p_micros, updated_at = now() where project_id = pb;
  end if;
  insert into public.gateway_holds (user_id, plan, provider, model, project_id, held_micros, held_provider_micros, period_start, agent, task, project_budget)
    values (p_user, a.plan, p_provider, p_model, p_project, p_micros, p_provider_micros, a.period_start,
      case when p_agent ~ '^[A-Za-z0-9 ._-]{1,60}$' then p_agent end, case when p_task ~ '^[A-Za-z0-9._:-]{1,80}$' then p_task end,
      -- Only a budget of the same month: a project budget's month starts with the account's.
      case when pb is not null and b.period_start = a.period_start then pb end)
    returning id into hold;                                              -- lock step 3 (a new row)
  update public.billing_accounts
    set balance_micros = balance_micros - p_micros, spent_micros = spent_micros + p_micros, updated_at = now()
    where user_id = p_user;
  return jsonb_build_object('ok', true, 'hold_id', hold, 'balance_micros', a.balance_micros - p_micros, 'plan', a.plan);
end $$;

create function public.gateway_settle(p_hold uuid, p_outcome text, p_input integer, p_output integer, p_cache_read integer,
  p_cache_write integer, p_provider_cost bigint, p_charged bigint, p_estimated boolean default false, p_status integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  owner uuid;
  result jsonb;
  a public.billing_accounts;
begin
  if p_outcome not in ('ok', 'failed', 'unknown', 'cancelled') then raise exception 'invalid_outcome' using errcode = '22023'; end if;
  if coalesce(p_provider_cost, 0) < 0 or coalesce(p_charged, 0) < 0 or least(p_input, p_output, p_cache_read, p_cache_write) < 0 then
    raise exception 'invalid_amount' using errcode = '22023';
  end if;
  if p_status is not null and (p_status < 100 or p_status > 599) then raise exception 'invalid_status' using errcode = '22023'; end if;
  select user_id into owner from public.gateway_holds where id = p_hold;
  if owner is null then raise exception 'no_hold' using errcode = 'P0002'; end if;
  select * into a from public.billing_accounts where user_id = owner for update;   -- lock step 1
  result := public.gateway_close_hold(p_hold, p_outcome, p_input, p_output, p_cache_read, p_cache_write, p_provider_cost, p_charged, p_estimated, p_status);
  select * into a from public.billing_accounts where user_id = owner;
  return result || jsonb_build_object('balance_micros', a.balance_micros);
end $$;

-- Everything to check against the AI companies' invoices (service role only): estimated costs, refusals assumed free,
-- and costs above what was held.
drop view public.gateway_followup;
create view public.gateway_followup with (security_invoker = true) as
  select u.created_at, u.outcome, u.provider_status, u.user_id, u.provider, u.model, u.provider_cost_micros, u.held_provider_micros,
    u.charged_micros, u.hold_id,
    case when u.outcome = 'failed' then 'assumed_free' when u.provider_cost_micros > u.held_provider_micros then 'over_hold' else 'estimated' end as reason
  from public.ai_usage u
  where u.cost_estimated or u.outcome = 'failed' or u.provider_cost_micros > u.held_provider_micros;
revoke all on public.gateway_followup from public, anon, authenticated;
grant select on public.gateway_followup to service_role;

-- The team owner sets a shared project's monthly Orqestra AI budget; null removes it.
create function public.set_project_ai_budget(p_project uuid, p_micros bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if not exists (select 1 from public.shared_projects sp join public.team_members tm on tm.team_id = sp.team_id
                 where sp.id = p_project and tm.user_id = me and tm.role = 'owner') then
    raise exception 'not_owner' using errcode = '42501';
  end if;
  if p_micros is null then
    delete from public.project_ai_budgets where project_id = p_project;
  elsif p_micros < 0 or p_micros > 100000000000 then
    raise exception 'invalid_budget' using errcode = '22023';
  else
    insert into public.project_ai_budgets (project_id, budget_micros, set_by) values (p_project, p_micros, me)
      on conflict (project_id) do update set budget_micros = excluded.budget_micros, set_by = me, updated_at = now();
  end if;
  return public.project_ai_usage(p_project);
end $$;

-- A shared project's budget and this month's use per member and per agent, for its members.
create function public.project_ai_usage(p_project uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  b public.project_ai_budgets;
  per_member jsonb;
  per_agent jsonb;
begin
  if me is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if not exists (select 1 from public.shared_projects sp join public.team_members tm on tm.team_id = sp.team_id
                 where sp.id = p_project and tm.user_id = me) then
    raise exception 'not_member' using errcode = '42501';
  end if;
  select * into b from public.project_ai_budgets where project_id = p_project;
  select coalesce(jsonb_agg(jsonb_build_object('user_id', x.user_id, 'email', x.email, 'requests', x.n, 'charged_micros', x.c) order by x.c desc), '[]'::jsonb)
    into per_member
    from (select u.user_id, max(tm.email) as email, count(*) as n, sum(u.charged_micros) as c
          from public.ai_usage u
          join public.shared_projects sp on sp.id = p_project
          left join public.team_members tm on tm.team_id = sp.team_id and tm.user_id = u.user_id
          where u.project_id = p_project::text and u.created_at >= date_trunc('month', now()) and u.outcome in ('ok', 'cancelled')
          group by u.user_id) x;
  select coalesce(jsonb_agg(jsonb_build_object('agent', x.agent, 'requests', x.n, 'input_tokens', x.i, 'output_tokens', x.o, 'charged_micros', x.c) order by x.c desc), '[]'::jsonb)
    into per_agent
    from (select coalesce(u.agent, '') as agent, count(*) as n, sum(u.input_tokens + u.cache_read_tokens + u.cache_write_tokens) as i,
            sum(u.output_tokens) as o, sum(u.charged_micros) as c
          from public.ai_usage u
          where u.project_id = p_project::text and u.created_at >= date_trunc('month', now()) and u.outcome in ('ok', 'cancelled')
          group by coalesce(u.agent, '')) x;
  return jsonb_build_object('project_id', p_project,
    'budget_micros', b.budget_micros,
    'spent_micros', case when b.period_start >= date_trunc('month', now()) then b.spent_micros else 0 end,
    'members', per_member, 'agents', per_agent);
end $$;

revoke all on function public.gateway_project_budget(uuid, text) from public, anon, authenticated;
revoke all on function public.gateway_lock_project_budget(uuid) from public, anon, authenticated;
revoke all on function public.gateway_close_hold(uuid, text, integer, integer, integer, integer, bigint, bigint, boolean, integer) from public, anon, authenticated;
revoke all on function public.gateway_reserve(uuid, text, text, text, bigint, bigint, text, text) from public, anon, authenticated;
revoke all on function public.gateway_settle(uuid, text, integer, integer, integer, integer, bigint, bigint, boolean, integer) from public, anon, authenticated;
grant execute on function public.gateway_reserve(uuid, text, text, text, bigint, bigint, text, text) to service_role;
grant execute on function public.gateway_settle(uuid, text, integer, integer, integer, integer, bigint, bigint, boolean, integer) to service_role;
revoke all on function public.set_project_ai_budget(uuid, bigint) from public, anon;
revoke all on function public.project_ai_usage(uuid) from public, anon;
grant execute on function public.set_project_ai_budget(uuid, bigint) to authenticated;
grant execute on function public.project_ai_usage(uuid) to authenticated;
