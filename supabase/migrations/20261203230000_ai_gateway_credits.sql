-- Orqestra AI: the built-in AI that runs through Orqestra's own server (supabase/functions/ai-gateway), so a customer
-- needs no AI account of their own. This migration holds the plans, each person's credits and budget, and every
-- request the gateway made. Only the gateway (service role) spends credits; the app reads its own numbers.
--
-- 1 credit = 0.01 USD of what the AI company charges Orqestra (the gateway's rate table, GATEWAY_RATES).
-- The plan sizes below are TEST VALUES until Philip sets the real ones; payments stay in test mode
-- (billing_accounts.payments_mode) until real customer payments are switched on explicitly.

create table public.billing_plans (
  id text primary key check (id in ('free', 'pro', 'team')),
  name text not null,
  monthly_credits integer not null check (monthly_credits >= 0),
  sort smallint not null
);
insert into public.billing_plans (id, name, monthly_credits, sort) values
  ('free', 'Free', 100, 1),
  ('pro', 'Pro', 2000, 2),
  ('team', 'Team', 10000, 3);
alter table public.billing_plans enable row level security;
create policy billing_plans_read on public.billing_plans for select to authenticated using (true);
grant select on public.billing_plans to authenticated;

create table public.billing_accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  plan text not null default 'free' references public.billing_plans (id),
  -- Credits left this month. Credits held for a request that is going on are already taken off.
  credits_left integer not null default 0 check (credits_left >= 0),
  spent_this_period integer not null default 0 check (spent_this_period >= 0),
  -- The person's own cap for a month, in credits (null: the plan's credits are the only limit).
  monthly_budget integer check (monthly_budget is null or monthly_budget >= 0),
  period_start timestamptz not null default date_trunc('month', now()),
  payments_mode text not null default 'test' check (payments_mode in ('test', 'live')),
  updated_at timestamptz not null default now()
);
alter table public.billing_accounts enable row level security;
create policy billing_accounts_own on public.billing_accounts for select to authenticated using (user_id = (select auth.uid()));
grant select on public.billing_accounts to authenticated;

create table public.ai_usage (
  id bigserial primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id text check (project_id is null or project_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  provider text not null check (provider in ('anthropic', 'openai')),
  model text not null check (model ~ '^[A-Za-z0-9._:-]{1,80}$'),
  input_tokens integer not null check (input_tokens >= 0),
  output_tokens integer not null check (output_tokens >= 0),
  credits integer not null check (credits >= 0),
  created_at timestamptz not null default now()
);
create index ai_usage_user_time on public.ai_usage (user_id, created_at desc);
alter table public.ai_usage enable row level security;
create policy ai_usage_own on public.ai_usage for select to authenticated using (user_id = (select auth.uid()));
grant select on public.ai_usage to authenticated;

-- The person's account, made on first use (Free plan) and filled up when a new month starts. Locked for the caller's
-- transaction, so two requests at the same time cannot both spend the same credits.
create function public.gateway_account(p_user uuid) returns public.billing_accounts
language plpgsql security definer set search_path = '' as $$
declare
  a public.billing_accounts;
begin
  insert into public.billing_accounts (user_id, credits_left)
    select p_user, p.monthly_credits from public.billing_plans p where p.id = 'free'
    on conflict (user_id) do nothing;
  select * into a from public.billing_accounts where user_id = p_user for update;
  if a.period_start < date_trunc('month', now()) then
    update public.billing_accounts b
      set credits_left = p.monthly_credits, spent_this_period = 0, period_start = date_trunc('month', now()), updated_at = now()
      from public.billing_plans p
      where b.user_id = p_user and p.id = b.plan
      returning b.* into a;
  end if;
  return a;
end $$;

-- Holds the most a request can cost before it is sent. Refused without enough credits, or past the person's budget.
create function public.gateway_reserve(p_user uuid, p_credits integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.billing_accounts;
begin
  if p_credits is null or p_credits < 0 or p_credits > 1000000 then raise exception 'invalid_credits' using errcode = '22023'; end if;
  a := public.gateway_account(p_user);
  if a.credits_left < p_credits then
    return jsonb_build_object('ok', false, 'reason', 'no_credits', 'credits_left', a.credits_left, 'plan', a.plan);
  end if;
  if a.monthly_budget is not null and a.spent_this_period + p_credits > a.monthly_budget then
    return jsonb_build_object('ok', false, 'reason', 'budget', 'credits_left', a.credits_left, 'plan', a.plan);
  end if;
  update public.billing_accounts
    set credits_left = credits_left - p_credits, spent_this_period = spent_this_period + p_credits, updated_at = now()
    where user_id = p_user;
  return jsonb_build_object('ok', true, 'credits_left', a.credits_left - p_credits, 'plan', a.plan);
end $$;

-- After the answer: what the request really cost replaces what was held (a failed request costs nothing), and the
-- request is recorded when the AI company counted any tokens.
create function public.gateway_settle(p_user uuid, p_reserved integer, p_credits integer, p_provider text, p_model text,
  p_input integer, p_output integer, p_project text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.billing_accounts;
  delta integer;
begin
  if p_reserved is null or p_reserved < 0 or p_credits is null or p_credits < 0 then raise exception 'invalid_credits' using errcode = '22023'; end if;
  select * into a from public.billing_accounts where user_id = p_user for update;
  if not found then raise exception 'no_account' using errcode = 'P0002'; end if;
  delta := p_reserved - p_credits;
  update public.billing_accounts
    set credits_left = greatest(0, credits_left + delta),
        spent_this_period = greatest(0, spent_this_period - delta),
        updated_at = now()
    where user_id = p_user
    returning * into a;
  if coalesce(p_input, 0) > 0 or coalesce(p_output, 0) > 0 or p_credits > 0 then
    insert into public.ai_usage (user_id, project_id, provider, model, input_tokens, output_tokens, credits)
      values (p_user, p_project, p_provider, p_model, coalesce(p_input, 0), coalesce(p_output, 0), p_credits);
  end if;
  return jsonb_build_object('credits_left', a.credits_left, 'spent', a.spent_this_period, 'plan', a.plan);
end $$;

-- A plan change (from the payment provider's webhook, in test mode until payments are switched on): the new plan's
-- credits for the rest of the month, less what was spent.
create function public.gateway_set_plan(p_user uuid, p_plan text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  credits integer;
  a public.billing_accounts;
begin
  select monthly_credits into credits from public.billing_plans where id = p_plan;
  if not found then raise exception 'invalid_plan' using errcode = '22023'; end if;
  a := public.gateway_account(p_user);
  update public.billing_accounts
    set plan = p_plan, credits_left = greatest(0, credits - spent_this_period), updated_at = now()
    where user_id = p_user
    returning * into a;
  return jsonb_build_object('plan', a.plan, 'credits_left', a.credits_left);
end $$;

revoke all on function public.gateway_account(uuid) from public, anon, authenticated;
revoke all on function public.gateway_reserve(uuid, integer) from public, anon, authenticated;
revoke all on function public.gateway_settle(uuid, integer, integer, text, text, integer, integer, text) from public, anon, authenticated;
revoke all on function public.gateway_set_plan(uuid, text) from public, anon, authenticated;
grant execute on function public.gateway_reserve(uuid, integer) to service_role;
grant execute on function public.gateway_settle(uuid, integer, integer, text, text, integer, integer, text) to service_role;
grant execute on function public.gateway_set_plan(uuid, text) to service_role;

-- For the app's AI & Billing tab: the signed-in person's plan, credits, budget and this month's use per model.
create function public.my_ai_billing() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  a public.billing_accounts;
  plan_credits integer;
  per_model jsonb;
begin
  if me is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  a := public.gateway_account(me);
  select monthly_credits into plan_credits from public.billing_plans where id = a.plan;
  select coalesce(jsonb_agg(jsonb_build_object('provider', provider, 'model', model, 'requests', n, 'input_tokens', i, 'output_tokens', o, 'credits', c) order by c desc), '[]'::jsonb)
    into per_model
    from (
      select provider, model, count(*) as n, sum(input_tokens) as i, sum(output_tokens) as o, sum(credits) as c
      from public.ai_usage where user_id = me and created_at >= a.period_start
      group by provider, model
    ) u;
  return jsonb_build_object('plan', a.plan, 'plan_credits', plan_credits, 'credits_left', a.credits_left, 'spent', a.spent_this_period,
    'monthly_budget', a.monthly_budget, 'period_start', a.period_start, 'payments_mode', a.payments_mode, 'models', per_model);
end $$;

-- The person's own monthly cap in credits; null removes it.
create function public.set_ai_budget(p_credits integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'not_signed_in' using errcode = '28000'; end if;
  if p_credits is not null and (p_credits < 0 or p_credits > 10000000) then raise exception 'invalid_budget' using errcode = '22023'; end if;
  perform public.gateway_account(me);
  update public.billing_accounts set monthly_budget = p_credits, updated_at = now() where user_id = me;
  return public.my_ai_billing();
end $$;

revoke all on function public.my_ai_billing() from public, anon;
revoke all on function public.set_ai_budget(integer) from public, anon;
grant execute on function public.my_ai_billing() to authenticated;
grant execute on function public.set_ai_budget(integer) to authenticated;
