-- Orqestra AI: the built-in AI that runs through Orqestra's own server (supabase/functions/ai-gateway), so a customer
-- needs no AI account of their own. This migration holds the plans, each person's balance and budget, the amounts held
-- for requests that are going on, and every request the gateway made. Only the gateway (service role) spends; the app
-- reads its own numbers.
--
-- Money is counted in micro-dollars (1 micro = 0.000001 USD of what the AI company charges Orqestra), so even the
-- cheapest request costs what it really cost, not a rounded-up cent. The app shows credits: 1 credit = 0.01 USD =
-- 10 000 micros. The plan sizes below are TEST VALUES until the real costs are measured; payments stay in test mode
-- (billing_accounts.payments_mode) until real customer payments are switched on explicitly.

create table public.billing_plans (
  id text primary key check (id in ('free', 'pro', 'team')),
  name text not null,
  monthly_micros bigint not null check (monthly_micros >= 0),
  sort smallint not null
);
insert into public.billing_plans (id, name, monthly_micros, sort) values
  ('free', 'Free', 1000000, 1),     -- 1 USD (test value)
  ('pro', 'Pro', 20000000, 2),      -- 20 USD (test value)
  ('team', 'Team', 100000000, 3);   -- 100 USD (test value)
alter table public.billing_plans enable row level security;
create policy billing_plans_read on public.billing_plans for select to authenticated using (true);
grant select on public.billing_plans to authenticated;

create table public.billing_accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  plan text not null default 'free' references public.billing_plans (id),
  -- Left this month. Amounts held for requests that are going on are already taken off.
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

-- One row per request: the most it may cost is held when it starts, and it is settled exactly once. A hold that is
-- never settled (the server stopped in the middle) is released after HOLD_MINUTES and marked 'expired'.
create table public.gateway_holds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  held_micros bigint not null check (held_micros >= 0),
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  outcome text check (outcome in ('ok', 'failed', 'unknown', 'expired'))
);
create index gateway_holds_open on public.gateway_holds (user_id, created_at) where settled_at is null;
alter table public.gateway_holds enable row level security;

create table public.ai_usage (
  id bigserial primary key,
  hold_id uuid unique references public.gateway_holds (id) on delete set null,
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id text check (project_id is null or project_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  provider text not null check (provider in ('anthropic', 'openai')),
  model text not null check (model ~ '^[A-Za-z0-9._:-]{1,80}$'),
  input_tokens integer not null check (input_tokens >= 0),
  output_tokens integer not null check (output_tokens >= 0),
  -- What the person was charged.
  cost_micros bigint not null check (cost_micros >= 0),
  -- ok: answered. failed: the AI company refused before answering (it bills nothing). unknown: the connection broke
  -- after the request was sent, so the AI company may have billed Orqestra; the person is not charged, and these rows
  -- are what to compare with the AI company's invoice.
  outcome text not null default 'ok' check (outcome in ('ok', 'failed', 'unknown')),
  created_at timestamptz not null default now()
);
create index ai_usage_user_time on public.ai_usage (user_id, created_at desc);
alter table public.ai_usage enable row level security;
create policy ai_usage_own on public.ai_usage for select to authenticated using (user_id = (select auth.uid()));
grant select on public.ai_usage to authenticated;

-- The person's account, made on first use (Free plan): holds left open too long are released, and a new month fills
-- it up. Locked for the caller's transaction, so two requests at the same time cannot both spend the same money.
create function public.gateway_account(p_user uuid) returns public.billing_accounts
language plpgsql security definer set search_path = '' as $$
declare
  a public.billing_accounts;
  stale bigint;
begin
  insert into public.billing_accounts (user_id, balance_micros)
    select p_user, p.monthly_micros from public.billing_plans p where p.id = 'free'
    on conflict (user_id) do nothing;
  select * into a from public.billing_accounts where user_id = p_user for update;
  with released as (
    update public.gateway_holds set settled_at = now(), outcome = 'expired'
      where user_id = p_user and settled_at is null and created_at < now() - interval '15 minutes'
      returning held_micros
  ) select coalesce(sum(held_micros), 0) into stale from released;
  if stale > 0 then
    update public.billing_accounts
      set balance_micros = balance_micros + stale, spent_micros = greatest(0, spent_micros - stale), updated_at = now()
      where user_id = p_user
      returning * into a;
  end if;
  if a.period_start < date_trunc('month', now()) then
    update public.billing_accounts b
      set balance_micros = p.monthly_micros, spent_micros = 0, period_start = date_trunc('month', now()), updated_at = now()
      from public.billing_plans p
      where b.user_id = p_user and p.id = b.plan
      returning b.* into a;
  end if;
  return a;
end $$;

-- Holds the most a request can cost before it is sent, and returns the hold's id. Refused without enough left, or past
-- the person's budget.
create function public.gateway_reserve(p_user uuid, p_micros bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.billing_accounts;
  hold uuid;
begin
  if p_micros is null or p_micros < 0 or p_micros > 1000000000 then raise exception 'invalid_amount' using errcode = '22023'; end if;
  a := public.gateway_account(p_user);
  if a.balance_micros < p_micros then
    return jsonb_build_object('ok', false, 'reason', 'no_credits', 'balance_micros', a.balance_micros, 'plan', a.plan);
  end if;
  if a.budget_micros is not null and a.spent_micros + p_micros > a.budget_micros then
    return jsonb_build_object('ok', false, 'reason', 'budget', 'balance_micros', a.balance_micros, 'plan', a.plan);
  end if;
  insert into public.gateway_holds (user_id, held_micros) values (p_user, p_micros) returning id into hold;
  update public.billing_accounts
    set balance_micros = balance_micros - p_micros, spent_micros = spent_micros + p_micros, updated_at = now()
    where user_id = p_user;
  return jsonb_build_object('ok', true, 'hold_id', hold, 'balance_micros', a.balance_micros - p_micros, 'plan', a.plan);
end $$;

-- After the answer, once per hold: what the request really cost (never more than was held) replaces the held amount.
-- A second settle of the same hold, or one after it expired, changes nothing.
create function public.gateway_settle(p_hold uuid, p_micros bigint, p_outcome text, p_provider text, p_model text,
  p_input integer, p_output integer, p_project text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  h public.gateway_holds;
  a public.billing_accounts;
  cost bigint;
begin
  if p_micros is null or p_micros < 0 then raise exception 'invalid_amount' using errcode = '22023'; end if;
  if p_outcome not in ('ok', 'failed', 'unknown') then raise exception 'invalid_outcome' using errcode = '22023'; end if;
  select * into h from public.gateway_holds where id = p_hold for update;
  if not found then raise exception 'no_hold' using errcode = 'P0002'; end if;
  if h.settled_at is not null then
    select * into a from public.billing_accounts where user_id = h.user_id;
    return jsonb_build_object('settled', false, 'outcome', h.outcome, 'balance_micros', a.balance_micros);
  end if;
  -- Only an answered request is charged.
  cost := case when p_outcome = 'ok' then least(p_micros, h.held_micros) else 0 end;
  select * into a from public.billing_accounts where user_id = h.user_id for update;
  update public.gateway_holds set settled_at = now(), outcome = p_outcome where id = p_hold;
  update public.billing_accounts
    set balance_micros = balance_micros + (h.held_micros - cost),
        spent_micros = greatest(0, spent_micros - (h.held_micros - cost)),
        updated_at = now()
    where user_id = h.user_id
    returning * into a;
  if p_outcome <> 'failed' or coalesce(p_input, 0) > 0 or coalesce(p_output, 0) > 0 then
    insert into public.ai_usage (hold_id, user_id, project_id, provider, model, input_tokens, output_tokens, cost_micros, outcome)
      values (p_hold, h.user_id, p_project, p_provider, p_model, coalesce(p_input, 0), coalesce(p_output, 0), cost, p_outcome);
  end if;
  return jsonb_build_object('settled', true, 'cost_micros', cost, 'balance_micros', a.balance_micros, 'plan', a.plan);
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

revoke all on function public.gateway_account(uuid) from public, anon, authenticated;
revoke all on function public.gateway_reserve(uuid, bigint) from public, anon, authenticated;
revoke all on function public.gateway_settle(uuid, bigint, text, text, text, integer, integer, text) from public, anon, authenticated;
revoke all on function public.gateway_set_plan(uuid, text) from public, anon, authenticated;
grant execute on function public.gateway_reserve(uuid, bigint) to service_role;
grant execute on function public.gateway_settle(uuid, bigint, text, text, text, integer, integer, text) to service_role;
grant execute on function public.gateway_set_plan(uuid, text) to service_role;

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
  select coalesce(jsonb_agg(jsonb_build_object('provider', provider, 'model', model, 'requests', n, 'input_tokens', i, 'output_tokens', o, 'cost_micros', c) order by c desc), '[]'::jsonb)
    into per_model
    from (
      select provider, model, count(*) as n, sum(input_tokens) as i, sum(output_tokens) as o, sum(cost_micros) as c
      from public.ai_usage where user_id = me and created_at >= a.period_start and outcome = 'ok'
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
