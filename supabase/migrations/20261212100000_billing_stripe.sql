-- Subscriptions and AI credits through Stripe (test mode first). The billing Edge Function
-- (supabase/functions/billing) is the only writer: it creates Checkout and Customer Portal sessions for the signed-in
-- person and applies Stripe's events. The app only reads its own numbers (my_ai_billing). See docs/betalning.md.
--
--   billing_plans          Free, Pro, Max and Business (and the older Team): monthly credits, limits, prices and the
--                          Stripe price ids. Changed with billing_set_plan_config (service role), never in code.
--   billing_customers      which Stripe customer belongs to which account. Only the server writes it.
--   billing_subscriptions  the Stripe subscriptions, as last read from Stripe (never only from an event).
--   credit_ledger          every credit given or taken back, once per source (a Stripe invoice, refund or event id).
--   stripe_events          the events handled, so one event is never applied twice.
--
-- Credits follow the paid period: the invoice for a period sets the balance to the plan's monthly credits. An upgrade
-- gives the difference at once; a downgrade or cancellation applies from the next period. Free accounts keep the
-- calendar month as before. Money in micro-dollars, as the gateway counts.

alter table public.billing_plans drop constraint if exists billing_plans_id_check;
alter table public.billing_plans add constraint billing_plans_id_check check (id in ('free', 'pro', 'max', 'business', 'team'));
alter table public.billing_plans
  add column if not exists price_month_cents integer check (price_month_cents is null or price_month_cents >= 0),
  add column if not exists price_year_cents integer check (price_year_cents is null or price_year_cents >= 0),
  add column if not exists currency text not null default 'usd' check (currency ~ '^[a-z]{3}$'),
  add column if not exists stripe_price_month text check (stripe_price_month is null or stripe_price_month ~ '^price_[A-Za-z0-9]{1,100}$'),
  add column if not exists stripe_price_year text check (stripe_price_year is null or stripe_price_year ~ '^price_[A-Za-z0-9]{1,100}$'),
  -- Offered in Checkout and on the pricing page.
  add column if not exists available boolean not null default false;

-- TEST VALUES until Philip sets the real ones (billing_set_plan_config, or tools/billing/stripe-setup.mjs).
insert into public.billing_plans (id, name, monthly_micros, requests_per_minute, max_open_requests, sort) values
  ('max', 'Max', 100000000, 120, 40, 3),
  ('business', 'Business', 300000000, 240, 80, 4)
on conflict (id) do nothing;
update public.billing_plans set sort = 5 where id = 'team';
update public.billing_plans set price_month_cents = 0, price_year_cents = 0, available = true where id = 'free' and price_month_cents is null;
update public.billing_plans set price_month_cents = 2000, price_year_cents = 20000, available = true where id = 'pro' and price_month_cents is null;
update public.billing_plans set price_month_cents = 10000, price_year_cents = 100000, available = true where id = 'max' and price_month_cents is null;
update public.billing_plans set price_month_cents = 30000, price_year_cents = 300000, available = true where id = 'business' and price_month_cents is null;
create unique index if not exists billing_plans_price_month_idx on public.billing_plans (stripe_price_month) where stripe_price_month is not null;
create unique index if not exists billing_plans_price_year_idx on public.billing_plans (stripe_price_year) where stripe_price_year is not null;

create table if not exists public.billing_customers (
  user_id uuid primary key references auth.users (id) on delete cascade,
  customer_id text not null unique check (customer_id ~ '^cus_[A-Za-z0-9]{1,100}$'),
  mode text not null check (mode in ('test', 'live')),
  created_at timestamptz not null default now()
);
alter table public.billing_customers enable row level security;
revoke all on public.billing_customers from public, anon, authenticated;

create table if not exists public.billing_subscriptions (
  subscription_id text primary key check (subscription_id ~ '^sub_[A-Za-z0-9]{1,100}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  customer_id text not null,
  plan text not null references public.billing_plans (id),
  billing_interval text not null check (billing_interval in ('month', 'year')),
  status text not null check (status in ('incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused')),
  period_start timestamptz not null,
  period_end timestamptz not null,
  cancel_at_period_end boolean not null default false,
  updated_at timestamptz not null default now()
);
create index if not exists billing_subscriptions_user_idx on public.billing_subscriptions (user_id);
alter table public.billing_subscriptions enable row level security;
revoke all on public.billing_subscriptions from public, anon, authenticated;

create table if not exists public.credit_ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('plan_grant', 'plan_upgrade', 'plan_end', 'refund', 'correction')),
  -- Positive: given. Negative: taken back.
  micros bigint not null,
  source text not null check (source in ('stripe', 'admin', 'system')),
  -- The Stripe invoice, refund or subscription period this row is for: each gives credits once.
  source_id text not null unique check (length(source_id) between 1 and 200),
  balance_after bigint not null check (balance_after >= 0),
  created_at timestamptz not null default now()
);
create index if not exists credit_ledger_user_idx on public.credit_ledger (user_id, created_at desc);
alter table public.credit_ledger enable row level security;
revoke all on public.credit_ledger from public, anon, authenticated;
drop policy if exists credit_ledger_own on public.credit_ledger;
create policy credit_ledger_own on public.credit_ledger for select to authenticated using (user_id = (select auth.uid()));
grant select on public.credit_ledger to authenticated;

create table if not exists public.stripe_events (
  id text primary key check (id ~ '^evt_[A-Za-z0-9]{1,100}$'),
  type text not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  error text
);
alter table public.stripe_events enable row level security;
revoke all on public.stripe_events from public, anon, authenticated;

-- A paid account's balance is renewed by its invoices, not by the calendar.
create or replace function private.billing_paid(p_user uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.billing_subscriptions
    where user_id = p_user and status in ('active', 'trialing', 'past_due')
  )
$$;

-- Adds a ledger row and moves the balance with it (never below zero), unless the source was used before. The caller
-- holds the account's row (gateway_account).
create or replace function private.billing_ledger(p_user uuid, p_kind text, p_micros bigint, p_source text, p_source_id text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  before bigint;
  after bigint;
  added bigint;
begin
  select balance_micros into before from public.billing_accounts where user_id = p_user for update;
  after := greatest(0, before + p_micros);
  insert into public.credit_ledger (user_id, kind, micros, source, source_id, balance_after)
  values (p_user, p_kind, after - before, p_source, p_source_id, after)
  on conflict (source_id) do nothing
  returning id into added;
  if added is null then return false; end if;
  update public.billing_accounts set balance_micros = after, updated_at = now() where user_id = p_user;
  return true;
end $$;

-- Yearly plans: each new month of the paid year sets the balance to the monthly credits again, once per month.
create or replace function private.billing_renew_yearly(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  s public.billing_subscriptions;
  monthly bigint;
  months integer;
  bal bigint;
begin
  select * into s from public.billing_subscriptions
    where user_id = p_user and billing_interval = 'year' and status in ('active', 'trialing', 'past_due') and now() < period_end
    order by period_start desc limit 1;
  if not found then return; end if;
  months := (extract(year from age(now(), s.period_start)) * 12 + extract(month from age(now(), s.period_start)))::integer;
  if months < 1 then return; end if;
  select monthly_micros into monthly from public.billing_plans where id = s.plan;
  select balance_micros into bal from public.billing_accounts where user_id = p_user;
  if private.billing_ledger(p_user, 'plan_grant', monthly - bal, 'system', 'year:' || s.subscription_id || ':' || months) then
    update public.billing_accounts set spent_micros = 0, period_start = s.period_start + make_interval(months => months), updated_at = now()
    where user_id = p_user;
  end if;
end $$;

-- As in 20261204100000_ai_gateway_followup_budgets.sql, except that only accounts without a paid subscription are
-- renewed at the turn of the month, and a yearly plan gets its monthly credits each month.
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
  if a.period_start < date_trunc('month', now()) and not private.billing_paid(p_user) then
    update public.billing_accounts b
      set balance_micros = p.monthly_micros, spent_micros = 0, period_start = date_trunc('month', now()), updated_at = now()
      from public.billing_plans p
      where b.user_id = p_user and p.id = b.plan;
  end if;
  perform private.billing_renew_yearly(p_user);
  select * into a from public.billing_accounts where user_id = p_user;
  return a;
end $$;

-- Which account a Stripe customer belongs to, and the other way round. A customer is linked once, to one account.
create or replace function public.billing_customer(p_user uuid, p_customer text, p_mode text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  existing text;
begin
  if p_user is null then raise exception 'bad_user' using errcode = '22023'; end if;
  select customer_id into existing from public.billing_customers where user_id = p_user;
  if p_customer is null then return existing; end if;
  if existing is not null then
    if existing <> p_customer then raise exception 'customer_mismatch' using errcode = '23505'; end if;
    return existing;
  end if;
  insert into public.billing_customers (user_id, customer_id, mode) values (p_user, p_customer, p_mode);
  return p_customer;
end $$;

create or replace function public.billing_user_for_customer(p_customer text) returns uuid
language sql stable security definer set search_path = '' as $$
  select user_id from public.billing_customers where customer_id = p_customer
$$;

-- Records an event once. Returns false when it was handled before (nothing to do).
create or replace function public.billing_event_begin(p_id text, p_type text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  done timestamptz;
begin
  insert into public.stripe_events (id, type) values (p_id, p_type) on conflict (id) do nothing;
  select processed_at into done from public.stripe_events where id = p_id for update;
  return done is null;
end $$;

create or replace function public.billing_event_end(p_id text, p_error text) returns void
language sql security definer set search_path = '' as $$
  update public.stripe_events
  set processed_at = case when p_error is null then now() else null end, error = left(p_error, 500)
  where id = p_id
$$;

-- billing_ledger for an account not yet held.
create or replace function private.billing_credit(p_user uuid, p_kind text, p_micros bigint, p_source text, p_source_id text)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform public.gateway_account(p_user);
  return private.billing_ledger(p_user, p_kind, p_micros, p_source, p_source_id);
end $$;

-- The account's subscription as Stripe has it now (the Edge Function reads it from Stripe before calling this).
-- p_sub: {id, customer, plan, interval, status, period_start, period_end (epoch seconds), cancel_at_period_end}.
-- The account's plan becomes the best plan among its active subscriptions, or Free. An upgrade gives the difference
-- in monthly credits at once (once per subscription period and plan); a downgrade waits for the next invoice.
create or replace function public.billing_sync_subscription(p_user uuid, p_sub jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.billing_accounts;
  old_plan public.billing_plans;
  new_plan public.billing_plans;
  v_id text := p_sub ->> 'id';
  v_start timestamptz := to_timestamp((p_sub ->> 'period_start')::bigint);
  owner uuid;
begin
  if p_user is null or v_id is null then raise exception 'bad_subscription' using errcode = '22023'; end if;
  select user_id into owner from public.billing_subscriptions where subscription_id = v_id;
  if owner is not null and owner <> p_user then raise exception 'subscription_mismatch' using errcode = '23505'; end if;
  a := public.gateway_account(p_user);  -- lock step 1, as in the gateway
  insert into public.billing_subscriptions as s (subscription_id, user_id, customer_id, plan, billing_interval, status, period_start, period_end, cancel_at_period_end)
  values (v_id, p_user, p_sub ->> 'customer', p_sub ->> 'plan', p_sub ->> 'interval', p_sub ->> 'status', v_start,
    to_timestamp((p_sub ->> 'period_end')::bigint), coalesce((p_sub ->> 'cancel_at_period_end')::boolean, false))
  on conflict (subscription_id) do update set
    plan = excluded.plan, billing_interval = excluded.billing_interval, status = excluded.status, period_start = excluded.period_start,
    period_end = excluded.period_end, cancel_at_period_end = excluded.cancel_at_period_end, updated_at = now();

  select * into old_plan from public.billing_plans where id = a.plan;
  select p.* into new_plan from public.billing_subscriptions s join public.billing_plans p on p.id = s.plan
    where s.user_id = p_user and s.status in ('active', 'trialing', 'past_due')
    order by p.monthly_micros desc limit 1;
  if new_plan.id is null then
    select * into new_plan from public.billing_plans where id = 'free';
  end if;

  if new_plan.id <> a.plan then
    if new_plan.monthly_micros > old_plan.monthly_micros then
      perform private.billing_credit(p_user, 'plan_upgrade', new_plan.monthly_micros - old_plan.monthly_micros, 'stripe',
        'upgrade:' || v_id || ':' || extract(epoch from v_start)::bigint || ':' || new_plan.id);
    elsif new_plan.id = 'free' then
      -- The paid period is over: the balance goes down to what Free gives, from now on by calendar month.
      perform private.billing_credit(p_user, 'plan_end', least(0, new_plan.monthly_micros - (select balance_micros from public.billing_accounts where user_id = p_user)),
        'stripe', 'end:' || v_id || ':' || extract(epoch from v_start)::bigint);
      update public.billing_accounts set period_start = date_trunc('month', now()), spent_micros = 0 where user_id = p_user;
    end if;
    update public.billing_accounts set plan = new_plan.id, updated_at = now() where user_id = p_user;
  end if;
  select * into a from public.billing_accounts where user_id = p_user;
  return jsonb_build_object('plan', a.plan, 'balance_micros', a.balance_micros);
end $$;

-- A paid invoice for a subscription period: the balance becomes the plan's monthly credits (unused credits do not
-- carry over), once per invoice. A yearly plan gets its monthly credits each month (private.billing_renew_yearly).
create or replace function public.billing_invoice_paid(p_user uuid, p_invoice text, p_plan text, p_period_start bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.billing_accounts;
  monthly bigint;
begin
  if p_invoice is null or p_invoice !~ '^in_[A-Za-z0-9]{1,100}$' then raise exception 'bad_invoice' using errcode = '22023'; end if;
  select monthly_micros into monthly from public.billing_plans where id = p_plan;
  if not found then raise exception 'invalid_plan' using errcode = '22023'; end if;
  a := public.gateway_account(p_user);
  if private.billing_ledger(p_user, 'plan_grant', monthly - a.balance_micros, 'stripe', p_invoice) then
    update public.billing_accounts set spent_micros = 0, period_start = to_timestamp(p_period_start), updated_at = now() where user_id = p_user;
  end if;
  select * into a from public.billing_accounts where user_id = p_user;
  return jsonb_build_object('plan', a.plan, 'balance_micros', a.balance_micros);
end $$;

-- Money given back for a payment: the same share of that period's credits is taken back, never below zero.
create or replace function public.billing_refund(p_user uuid, p_refund text, p_plan text, p_share numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  monthly bigint;
  a public.billing_accounts;
begin
  if p_share is null or p_share < 0 or p_share > 1 then raise exception 'bad_share' using errcode = '22023'; end if;
  select monthly_micros into monthly from public.billing_plans where id = p_plan;
  if not found then raise exception 'invalid_plan' using errcode = '22023'; end if;
  perform private.billing_credit(p_user, 'refund', -round(monthly * p_share)::bigint, 'stripe', p_refund);
  select * into a from public.billing_accounts where user_id = p_user;
  return jsonb_build_object('plan', a.plan, 'balance_micros', a.balance_micros);
end $$;

-- Prices, credits and limits of a plan, and its Stripe price ids (tools/billing/stripe-setup.mjs prints the call).
create or replace function public.billing_set_plan_config(p_plan text, p_config jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  update public.billing_plans set
    name = coalesce(p_config ->> 'name', name),
    monthly_micros = coalesce((p_config ->> 'monthly_micros')::bigint, monthly_micros),
    requests_per_minute = coalesce((p_config ->> 'requests_per_minute')::integer, requests_per_minute),
    max_open_requests = coalesce((p_config ->> 'max_open_requests')::integer, max_open_requests),
    price_month_cents = coalesce((p_config ->> 'price_month_cents')::integer, price_month_cents),
    price_year_cents = coalesce((p_config ->> 'price_year_cents')::integer, price_year_cents),
    currency = coalesce(p_config ->> 'currency', currency),
    stripe_price_month = case when p_config ? 'stripe_price_month' then p_config ->> 'stripe_price_month' else stripe_price_month end,
    stripe_price_year = case when p_config ? 'stripe_price_year' then p_config ->> 'stripe_price_year' else stripe_price_year end,
    available = coalesce((p_config ->> 'available')::boolean, available)
  where id = p_plan;
  if not found then raise exception 'invalid_plan' using errcode = '22023'; end if;
  return (select to_jsonb(p) from public.billing_plans p where id = p_plan);
end $$;

-- For the app's AI & Billing tab: as before, plus the subscription (when there is one) and the plans on offer.
create or replace function public.my_ai_billing() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  a public.billing_accounts;
  plan_micros bigint;
  per_model jsonb;
  sub jsonb;
  plans jsonb;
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
  select jsonb_build_object('plan', s.plan, 'interval', s.billing_interval, 'status', s.status, 'period_end', s.period_end,
      'cancel_at_period_end', s.cancel_at_period_end)
    into sub
    from public.billing_subscriptions s
    where s.user_id = me and s.status <> 'incomplete_expired'
    order by (s.status in ('active', 'trialing', 'past_due')) desc, s.updated_at desc limit 1;
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'monthly_micros', monthly_micros, 'price_month_cents', price_month_cents,
      'price_year_cents', price_year_cents, 'currency', currency, 'checkout', stripe_price_month is not null or stripe_price_year is not null) order by sort), '[]'::jsonb)
    into plans
    from public.billing_plans where available;
  return jsonb_build_object('plan', a.plan, 'plan_micros', plan_micros, 'balance_micros', a.balance_micros, 'spent_micros', a.spent_micros,
    'budget_micros', a.budget_micros, 'period_start', a.period_start, 'payments_mode', a.payments_mode, 'models', per_model,
    'subscription', sub, 'plans', plans);
end $$;

revoke all on function private.billing_paid(uuid) from public, anon, authenticated;
revoke all on function private.billing_credit(uuid, text, bigint, text, text) from public, anon, authenticated;
revoke all on function public.billing_customer(uuid, text, text) from public, anon, authenticated;
revoke all on function public.billing_user_for_customer(text) from public, anon, authenticated;
revoke all on function public.billing_event_begin(text, text) from public, anon, authenticated;
revoke all on function public.billing_event_end(text, text) from public, anon, authenticated;
revoke all on function public.billing_sync_subscription(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.billing_invoice_paid(uuid, text, text, bigint) from public, anon, authenticated;
revoke all on function public.billing_refund(uuid, text, text, numeric) from public, anon, authenticated;
revoke all on function private.billing_ledger(uuid, text, bigint, text, text) from public, anon, authenticated;
revoke all on function private.billing_renew_yearly(uuid) from public, anon, authenticated;
revoke all on function public.billing_set_plan_config(text, jsonb) from public, anon, authenticated;
grant execute on function public.billing_customer(uuid, text, text) to service_role;
grant execute on function public.billing_user_for_customer(text) to service_role;
grant execute on function public.billing_event_begin(text, text) to service_role;
grant execute on function public.billing_event_end(text, text) to service_role;
grant execute on function public.billing_sync_subscription(uuid, jsonb) to service_role;
grant execute on function public.billing_invoice_paid(uuid, text, text, bigint) to service_role;
grant execute on function public.billing_refund(uuid, text, text, numeric) to service_role;
grant execute on function public.billing_set_plan_config(text, jsonb) to service_role;
revoke all on function public.my_ai_billing() from public, anon;
grant execute on function public.my_ai_billing() to authenticated;
