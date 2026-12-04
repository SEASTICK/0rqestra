-- Orqestra AI: the built-in AI that runs through Orqestra's own server (supabase/functions/ai-gateway), so a customer
-- needs no AI account of their own. This migration holds the plans, each person's balance and budget, Orqestra's own
-- limits, the amounts held for requests that are going on, and every request the gateway made. Only the gateway
-- (service role) spends; the app reads its own numbers. See docs/orqestra-ai.md.
--
-- Money is counted in micro-dollars (1 micro = 0.000001 USD), so even the cheapest request costs what it cost. Two
-- amounts are kept apart: what the AI company charges Orqestra (provider cost) and what the person is charged (the
-- provider cost times the gateway's markup). Every number below marked TEST VALUE is set from measured costs later;
-- payments stay in test mode (billing_accounts.payments_mode) until real customer payments are switched on.
--
-- Locks are always taken in the same order, so requests at the same time can wait for each other but never deadlock:
--   1. the person's billing_accounts row, 2. the month's gateway_spend row, 3. the gateway_holds row.

create table public.billing_plans (
  id text primary key check (id in ('free', 'pro', 'team')),
  name text not null,
  monthly_micros bigint not null check (monthly_micros >= 0),
  -- Against abuse and runaway agents: requests a minute, and requests going on at once (a team of agents).
  requests_per_minute integer not null check (requests_per_minute > 0),
  max_open_requests integer not null check (max_open_requests > 0),
  sort smallint not null
);
insert into public.billing_plans (id, name, monthly_micros, requests_per_minute, max_open_requests, sort) values
  ('free', 'Free', 1000000, 10, 4, 1),       -- TEST VALUES: 1 USD a month
  ('pro', 'Pro', 20000000, 60, 20, 2),       -- TEST VALUES: 20 USD
  ('team', 'Team', 100000000, 120, 40, 3);   -- TEST VALUES: 100 USD
alter table public.billing_plans enable row level security;
create policy billing_plans_read on public.billing_plans for select to authenticated using (true);
grant select on public.billing_plans to authenticated;

-- Orqestra's own limits for a month, for everyone together, on top of each person's plan: what the AI companies may
-- cost Orqestra in all, and how much of that free accounts may use. One row. Only the service role sees it.
create table public.gateway_limits (
  id boolean primary key default true check (id),
  monthly_cap_micros bigint not null check (monthly_cap_micros >= 0),
  free_cap_micros bigint not null check (free_cap_micros >= 0),
  updated_at timestamptz not null default now()
);
insert into public.gateway_limits (monthly_cap_micros, free_cap_micros) values (10000000, 2000000); -- TEST VALUES: 10 USD, 2 USD
alter table public.gateway_limits enable row level security;

-- What the AI companies may cost Orqestra this month: held amounts (at most) plus settled costs, in all and for free
-- accounts. Rows per month; only the service role sees them.
create table public.gateway_spend (
  period date primary key,
  provider_micros bigint not null default 0 check (provider_micros >= 0),
  free_micros bigint not null default 0 check (free_micros >= 0)
);
alter table public.gateway_spend enable row level security;

create table public.billing_accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  plan text not null default 'free' references public.billing_plans (id),
  -- Left this month, charged amounts. Amounts held for requests that are going on are already taken off.
  balance_micros bigint not null default 0 check (balance_micros >= 0),
  spent_micros bigint not null default 0 check (spent_micros >= 0),
  -- The person's own cap for a month (null: the plan is the only limit).
  budget_micros bigint check (budget_micros is null or budget_micros >= 0),
  period_start timestamptz not null default date_trunc('month', now()),
  payments_mode text not null default 'test' check (payments_mode in ('test', 'live')),
  updated_at timestamptz not null default now()
);
alter table public.billing_accounts enable row level security;
create policy billing_accounts_own on public.billing_accounts for select to authenticated using (user_id = (select auth.uid()));
grant select on public.billing_accounts to authenticated;

-- One row per request: the most it may cost is held when it starts, and it is settled exactly once. The month it was
-- held in is kept, so a request across the turn of a month never touches the new month's balance. A hold that is never
-- settled (the server stopped in the middle, or the database could not be reached) is released after 15 minutes as
-- 'expired' and listed in gateway_followup.
create table public.gateway_holds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  plan text not null,
  provider text not null check (provider in ('anthropic', 'openai')),
  model text not null check (model ~ '^[A-Za-z0-9._:-]{1,80}$'),
  project_id text check (project_id is null or project_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  held_micros bigint not null check (held_micros >= 0),
  held_provider_micros bigint not null check (held_provider_micros >= 0),
  period_start timestamptz not null,
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  outcome text check (outcome in ('ok', 'failed', 'unknown', 'cancelled', 'expired'))
);
create index gateway_holds_recent on public.gateway_holds (user_id, created_at desc);
create index gateway_holds_open on public.gateway_holds (user_id, created_at) where settled_at is null;
alter table public.gateway_holds enable row level security;

create table public.ai_usage (
  id bigserial primary key,
  hold_id uuid unique references public.gateway_holds (id) on delete set null,
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id text check (project_id is null or project_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  provider text not null check (provider in ('anthropic', 'openai')),
  model text not null check (model ~ '^[A-Za-z0-9._:-]{1,80}$'),
  input_tokens integer not null default 0 check (input_tokens >= 0),
  cache_read_tokens integer not null default 0 check (cache_read_tokens >= 0),
  cache_write_tokens integer not null default 0 check (cache_write_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  -- What the AI company charges Orqestra, from its token counts and the rate table. For 'unknown' and 'expired' the
  -- real cost is not known: the most it could be (what was held) is kept. For 'cancelled' the output is estimated
  -- from what came through. Both are marked estimated.
  provider_cost_micros bigint not null check (provider_cost_micros >= 0),
  cost_estimated boolean not null default false,
  -- What the person was charged.
  charged_micros bigint not null check (charged_micros >= 0),
  -- ok: answered. failed: the AI company refused before answering (it bills nothing). unknown: sent, but the answer
  -- broke off or could not be read. cancelled: the person stopped it while it answered. expired: never settled.
  -- The person is charged for 'ok' and 'cancelled' only.
  outcome text not null check (outcome in ('ok', 'failed', 'unknown', 'cancelled', 'expired')),
  created_at timestamptz not null default now()
);
create index ai_usage_user_time on public.ai_usage (user_id, created_at desc);
create index ai_usage_followup on public.ai_usage (created_at desc) where cost_estimated;
alter table public.ai_usage enable row level security;
create policy ai_usage_own on public.ai_usage for select to authenticated using (user_id = (select auth.uid()));
-- People see their own requests and what they were charged, not what they cost Orqestra.
grant select (id, user_id, project_id, provider, model, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, charged_micros, outcome, created_at) on public.ai_usage to authenticated;

-- Requests whose cost to Orqestra is estimated, to check against the AI companies' invoices. Service role only.
create view public.gateway_followup with (security_invoker = true) as
  select u.created_at, u.outcome, u.user_id, u.provider, u.model, u.provider_cost_micros as estimated_micros, u.charged_micros, u.hold_id
  from public.ai_usage u where u.cost_estimated;
revoke all on public.gateway_followup from public, anon, authenticated;
grant select on public.gateway_followup to service_role;

-- The month's gateway_spend row, locked (lock step 2). Made when the month's first request comes.
create function public.gateway_spend_row(p_period timestamptz) returns public.gateway_spend
language plpgsql security definer set search_path = '' as $$
declare
  s public.gateway_spend;
begin
  insert into public.gateway_spend (period) values (p_period::date) on conflict (period) do nothing;
  select * into s from public.gateway_spend where period = p_period::date for update;
  return s;
end $$;

-- Settles one hold whose account row the caller has locked (lock step 1): the spend row (step 2), then the hold
-- (step 3). Shared by gateway_settle and the release of expired holds.
create function public.gateway_close_hold(p_hold uuid, p_outcome text, p_input integer, p_output integer, p_cache_read integer,
  p_cache_write integer, p_provider_cost bigint, p_charged bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  h public.gateway_holds;
  a public.billing_accounts;
  cost bigint;
  charge bigint;
  estimated boolean := p_outcome in ('unknown', 'cancelled', 'expired');
begin
  select * into h from public.gateway_holds where id = p_hold;
  perform public.gateway_spend_row(h.period_start);
  select * into h from public.gateway_holds where id = p_hold for update;
  if h.settled_at is not null then
    return jsonb_build_object('settled', false, 'outcome', h.outcome);
  end if;
  charge := case when p_outcome in ('ok', 'cancelled') then least(greatest(p_charged, 0), h.held_micros) else 0 end;
  cost := case when p_outcome in ('ok', 'cancelled') then greatest(p_provider_cost, 0) when p_outcome = 'failed' then 0 else h.held_provider_micros end;
  update public.gateway_holds set settled_at = now(), outcome = p_outcome where id = p_hold;
  -- The month's total for Orqestra: the held estimate is replaced by the cost.
  update public.gateway_spend
    set provider_micros = greatest(0, provider_micros - h.held_provider_micros + cost),
        free_micros = case when h.plan = 'free' then greatest(0, free_micros - h.held_provider_micros + cost) else free_micros end
    where period = h.period_start::date;
  -- The person's balance, only while it is still the month the hold was made in (a new month started from full).
  update public.billing_accounts
    set balance_micros = balance_micros + (h.held_micros - charge),
        spent_micros = greatest(0, spent_micros - (h.held_micros - charge)),
        updated_at = now()
    where user_id = h.user_id and period_start = h.period_start
    returning * into a;
  if p_outcome <> 'failed' or coalesce(p_input, 0) + coalesce(p_output, 0) > 0 then
    insert into public.ai_usage (hold_id, user_id, project_id, provider, model, input_tokens, output_tokens, cache_read_tokens,
      cache_write_tokens, provider_cost_micros, cost_estimated, charged_micros, outcome)
    values (p_hold, h.user_id, h.project_id, h.provider, h.model, coalesce(p_input, 0), coalesce(p_output, 0), coalesce(p_cache_read, 0),
      coalesce(p_cache_write, 0), cost, estimated, charge, p_outcome);
  end if;
  return jsonb_build_object('settled', true, 'charged_micros', charge, 'provider_cost_micros', cost);
end $$;

-- The person's account, made on first use (Free plan) and locked (lock step 1). Holds left open for 15 minutes are
-- released as 'expired'; then a new month fills it up.
create function public.gateway_account(p_user uuid) returns public.billing_accounts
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
    perform public.gateway_close_hold(stale, 'expired', 0, 0, 0, 0, 0, 0);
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

-- Holds the most a request can cost before it is sent: p_micros is what the person may be charged, p_provider_micros
-- what it may cost Orqestra. Returns the hold's id, or why it is refused: the account (unconfirmed, too many requests,
-- no money left, own budget) or Orqestra's monthly limits (service_cap, free_cap).
create function public.gateway_reserve(p_user uuid, p_provider text, p_model text, p_project text, p_micros bigint, p_provider_micros bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.billing_accounts;
  p public.billing_plans;
  l public.gateway_limits;
  s public.gateway_spend;
  hold uuid;
  refuse text;
begin
  if p_micros is null or p_micros < 0 or p_micros > 1000000000 or p_provider_micros is null or p_provider_micros < 0 or p_provider_micros > p_micros then
    raise exception 'invalid_amount' using errcode = '22023';
  end if;
  if not exists (select 1 from auth.users u where u.id = p_user and u.email_confirmed_at is not null) then
    return jsonb_build_object('ok', false, 'reason', 'unconfirmed');
  end if;
  a := public.gateway_account(p_user);                       -- lock step 1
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
    s := public.gateway_spend_row(a.period_start);           -- lock step 2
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
  insert into public.gateway_holds (user_id, plan, provider, model, project_id, held_micros, held_provider_micros, period_start)
    values (p_user, a.plan, p_provider, p_model, p_project, p_micros, p_provider_micros, a.period_start)
    returning id into hold;                                  -- lock step 3 (a new row)
  update public.billing_accounts
    set balance_micros = balance_micros - p_micros, spent_micros = spent_micros + p_micros, updated_at = now()
    where user_id = p_user;
  return jsonb_build_object('ok', true, 'hold_id', hold, 'balance_micros', a.balance_micros - p_micros, 'plan', a.plan);
end $$;

-- After the answer, once per hold. ok and cancelled: the person pays what was charged (never more than was held) and
-- Orqestra's month counts the cost. failed: free, and nothing is counted. unknown: free for the person, the most it
-- could have cost stays counted for Orqestra, and it is listed for follow-up. A second settle changes nothing.
create function public.gateway_settle(p_hold uuid, p_outcome text, p_input integer, p_output integer, p_cache_read integer,
  p_cache_write integer, p_provider_cost bigint, p_charged bigint) returns jsonb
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
  select user_id into owner from public.gateway_holds where id = p_hold;
  if owner is null then raise exception 'no_hold' using errcode = 'P0002'; end if;
  select * into a from public.billing_accounts where user_id = owner for update;   -- lock step 1
  result := public.gateway_close_hold(p_hold, p_outcome, p_input, p_output, p_cache_read, p_cache_write, p_provider_cost, p_charged);
  select * into a from public.billing_accounts where user_id = owner;
  return result || jsonb_build_object('balance_micros', a.balance_micros);
end $$;

-- A plan change (from the payment provider's webhook, in test mode until payments are switched on): the new plan's
-- amount for the rest of the month, less what was spent.
create function public.gateway_set_plan(p_user uuid, p_plan text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  monthly bigint;
  a public.billing_accounts;
begin
  select monthly_micros into monthly from public.billing_plans where id = p_plan;
  if not found then raise exception 'invalid_plan' using errcode = '22023'; end if;
  a := public.gateway_account(p_user);
  update public.billing_accounts
    set plan = p_plan, balance_micros = greatest(0, monthly - spent_micros), updated_at = now()
    where user_id = p_user
    returning * into a;
  return jsonb_build_object('plan', a.plan, 'balance_micros', a.balance_micros);
end $$;

-- Orqestra's limits (service role, or Philip in the SQL editor).
create function public.gateway_set_limits(p_monthly_cap bigint, p_free_cap bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_monthly_cap is null or p_monthly_cap < 0 or p_free_cap is null or p_free_cap < 0 or p_free_cap > p_monthly_cap then
    raise exception 'invalid_limits' using errcode = '22023';
  end if;
  update public.gateway_limits set monthly_cap_micros = p_monthly_cap, free_cap_micros = p_free_cap, updated_at = now();
  return (select jsonb_build_object('monthly_cap_micros', monthly_cap_micros, 'free_cap_micros', free_cap_micros) from public.gateway_limits);
end $$;

revoke all on function public.gateway_spend_row(timestamptz) from public, anon, authenticated;
revoke all on function public.gateway_close_hold(uuid, text, integer, integer, integer, integer, bigint, bigint) from public, anon, authenticated;
revoke all on function public.gateway_account(uuid) from public, anon, authenticated;
revoke all on function public.gateway_reserve(uuid, text, text, text, bigint, bigint) from public, anon, authenticated;
revoke all on function public.gateway_settle(uuid, text, integer, integer, integer, integer, bigint, bigint) from public, anon, authenticated;
revoke all on function public.gateway_set_plan(uuid, text) from public, anon, authenticated;
revoke all on function public.gateway_set_limits(bigint, bigint) from public, anon, authenticated;
grant execute on function public.gateway_reserve(uuid, text, text, text, bigint, bigint) to service_role;
grant execute on function public.gateway_settle(uuid, text, integer, integer, integer, integer, bigint, bigint) to service_role;
grant execute on function public.gateway_set_plan(uuid, text) to service_role;
grant execute on function public.gateway_set_limits(bigint, bigint) to service_role;

-- For the app's AI & Billing tab: the signed-in person's plan, balance, budget and this month's use per model.
create function public.my_ai_billing() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  a public.billing_accounts;
  plan_micros bigint;
  per_model jsonb;
begin
  if me is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  a := public.gateway_account(me);
  select monthly_micros into plan_micros from public.billing_plans where id = a.plan;
  select coalesce(jsonb_agg(jsonb_build_object('provider', provider, 'model', model, 'requests', n, 'input_tokens', i, 'output_tokens', o, 'charged_micros', c) order by c desc), '[]'::jsonb)
    into per_model
    from (
      select provider, model, count(*) as n, sum(input_tokens + cache_read_tokens + cache_write_tokens) as i, sum(output_tokens) as o, sum(charged_micros) as c
      from public.ai_usage where user_id = me and created_at >= a.period_start and outcome in ('ok', 'cancelled')
      group by provider, model
    ) u;
  return jsonb_build_object('plan', a.plan, 'plan_micros', plan_micros, 'balance_micros', a.balance_micros, 'spent_micros', a.spent_micros,
    'budget_micros', a.budget_micros, 'period_start', a.period_start, 'payments_mode', a.payments_mode, 'models', per_model);
end $$;

-- The person's own monthly cap; null removes it.
create function public.set_ai_budget(p_micros bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if p_micros is not null and (p_micros < 0 or p_micros > 100000000000) then raise exception 'invalid_budget' using errcode = '22023'; end if;
  perform public.gateway_account(me);
  update public.billing_accounts set budget_micros = p_micros, updated_at = now() where user_id = me;
  return public.my_ai_billing();
end $$;

revoke all on function public.my_ai_billing() from public, anon;
revoke all on function public.set_ai_budget(bigint) from public, anon;
grant execute on function public.my_ai_billing() to authenticated;
grant execute on function public.set_ai_budget(bigint) to authenticated;
