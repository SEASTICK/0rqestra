-- Before the private beta (Commercial only): protection of the free credits and of Stripe's test mode, a record of
-- the money paid, the admin panel's numbers, and the prices for the pricing page. See docs/beta-skydd.md.
--
--   free_credit_claims    one free allowance per e-mail address (a+1@gmail.com and a.b@gmail.com are a@gmail.com),
--                         only for a confirmed address, not for throwaway domains, at most N new ones a day.
--   billing_testers       who may pay in Stripe's test mode. Anyone else gets no credits from a test payment, so a
--                         test card (4242…) cannot buy real AI use on Commercial.
--   billing_payments      every invoice paid and every refund, in the currency's smallest unit (revenue).
--   private.admins        who may open the admin panel (admin_* functions). Added with SQL by Philip.
--   public_plans()        the plans on offer, for the website's pricing page and the app (also signed out).
--
-- Money: payments in cents (the plan's currency), AI costs in micro-dollars as the gateway counts.

-- ---- Settings ------------------------------------------------------------------------------------------------------

alter table public.gateway_limits
  -- TEST VALUE: new free allowances a day for everyone together. Beyond it, new accounts wait until the next day.
  add column if not exists free_claims_per_day integer not null default 200 check (free_claims_per_day >= 0),
  -- False until the prices are decided: the pricing page then says that they are test prices.
  add column if not exists prices_final boolean not null default false;

-- ---- Free credits --------------------------------------------------------------------------------------------------

-- One key per mailbox: lower case, without a +tag, and for Gmail without dots (Gmail ignores both).
create or replace function private.email_key(p_email text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  e text := lower(trim(coalesce(p_email, '')));
  local text;
  domain text;
begin
  if position('@' in e) = 0 then return e; end if;
  local := split_part(e, '@', 1);
  domain := split_part(e, '@', 2);
  local := split_part(local, '+', 1);
  if domain in ('gmail.com', 'googlemail.com') then
    local := replace(local, '.', '');
    domain := 'gmail.com';
  end if;
  return local || '@' || domain;
end $$;

create table if not exists private.blocked_email_domains (
  domain text primary key check (domain ~ '^[a-z0-9.-]+\.[a-z]{2,}$'),
  added_at timestamptz not null default now()
);
-- Common throwaway mail services. Admins add more with admin_block_domain.
insert into private.blocked_email_domains (domain) values
  ('mailinator.com'), ('guerrillamail.com'), ('guerrillamail.net'), ('sharklasers.com'), ('grr.la'), ('10minutemail.com'),
  ('temp-mail.org'), ('tempmail.com'), ('yopmail.com'), ('trashmail.com'), ('getnada.com'), ('dispostable.com'),
  ('maildrop.cc'), ('mailnesia.com'), ('throwawaymail.com'), ('fakeinbox.com'), ('mintemail.com'), ('mohmal.com'),
  ('emailondeck.com'), ('tempmailo.com'), ('tempr.email'), ('discard.email'), ('spamgourmet.com'), ('mailpoof.com')
on conflict do nothing;

create table if not exists public.free_credit_claims (
  email_key text primary key,
  user_id uuid not null unique references auth.users (id) on delete cascade,
  claimed_at timestamptz not null default now()
);
create index if not exists free_credit_claims_recent on public.free_credit_claims (claimed_at desc);
alter table public.free_credit_claims enable row level security;
revoke all on public.free_credit_claims from public, anon, authenticated;

-- Why an account has no free credits (null: it has them). Kept so the app and the admin panel can say why.
alter table public.billing_accounts add column if not exists free_hold text
  check (free_hold is null or free_hold in ('unconfirmed', 'blocked_domain', 'duplicate', 'daily_limit', 'admin'));

-- Whether the account may have Free's credits, claiming the address's allowance the first time. Returns null when it
-- may, or the reason. An account deleted later keeps its address's claim, so a new account for it gets none.
create or replace function private.free_claim(p_user uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  u record;
  k text;
  owner uuid;
  per_day integer;
begin
  select id, email, email_confirmed_at into u from auth.users where id = p_user;
  if not found then return 'unconfirmed'; end if;
  if exists (select 1 from public.free_credit_claims where user_id = p_user) then return null; end if;
  if u.email_confirmed_at is null then return 'unconfirmed'; end if;
  if exists (select 1 from private.blocked_email_domains where domain = lower(split_part(u.email, '@', 2))) then return 'blocked_domain'; end if;
  k := private.email_key(u.email);
  select user_id into owner from public.free_credit_claims where email_key = k;
  if owner is not null then return 'duplicate'; end if;
  -- One at a time, so the day's count holds when many accounts are made at once.
  perform pg_advisory_xact_lock(hashtext('orqestra.free_claims'));
  select free_claims_per_day into per_day from public.gateway_limits;
  if (select count(*) from public.free_credit_claims where claimed_at > now() - interval '1 day') >= coalesce(per_day, 0) then
    return 'daily_limit';
  end if;
  insert into public.free_credit_claims (email_key, user_id) values (k, p_user) on conflict do nothing;
  select user_id into owner from public.free_credit_claims where email_key = k;
  return case when owner = p_user then null else 'duplicate' end;
end $$;

-- Accounts that exist already keep their credits: their addresses are claimed now, oldest account first.
insert into public.free_credit_claims (email_key, user_id, claimed_at)
select distinct on (private.email_key(u.email)) private.email_key(u.email), u.id, now() - interval '2 days'
from public.billing_accounts b join auth.users u on u.id = b.user_id
where u.email is not null and u.email_confirmed_at is not null
order by private.email_key(u.email), u.created_at
on conflict do nothing;

-- ---- Stripe test mode ----------------------------------------------------------------------------------------------

create table if not exists public.billing_testers (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.billing_testers enable row level security;
revoke all on public.billing_testers from public, anon, authenticated;

-- Whether a payment may give this account credits: a live customer, or a tester in test mode.
create or replace function private.billing_allowed(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select mode = 'live' from public.billing_customers where user_id = p_user), false)
      or exists (select 1 from public.billing_testers where user_id = p_user)
$$;

-- For the billing function: may this person open Checkout in test mode?
create or replace function public.billing_is_tester(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.billing_testers where user_id = p_user)
$$;

-- ---- The account, with the free checks -----------------------------------------------------------------------------

-- As in 20261212100000_billing_stripe.sql, except that Free's credits need a claim (private.free_claim): a new account
-- without one starts at 0, and Free's monthly renewal gives 0 until it has one.
create or replace function public.gateway_account(p_user uuid) returns public.billing_accounts
language plpgsql security definer set search_path = '' as $$
declare
  a public.billing_accounts;
  stale uuid;
  hold text;
  free_micros bigint;
begin
  select monthly_micros into free_micros from public.billing_plans where id = 'free';
  if not exists (select 1 from public.billing_accounts where user_id = p_user) then
    hold := private.free_claim(p_user);
    insert into public.billing_accounts (user_id, balance_micros, free_hold)
      values (p_user, case when hold is null then free_micros else 0 end, hold)
      on conflict (user_id) do nothing;
  end if;
  select * into a from public.billing_accounts where user_id = p_user for update;
  for stale in select id from public.gateway_holds
      where user_id = p_user and settled_at is null and created_at < now() - interval '15 minutes' order by created_at loop
    perform public.gateway_close_hold(stale, 'expired', 0, 0, 0, 0, 0, 0, true, null);
  end loop;
  -- A held free account is looked at again (the address confirmed, the day's limit passed), unless an admin held it.
  if a.plan = 'free' and a.free_hold is not null and a.free_hold <> 'admin' then
    hold := private.free_claim(p_user);
    if hold is null then
      update public.billing_accounts set free_hold = null, balance_micros = greatest(balance_micros, free_micros), updated_at = now()
        where user_id = p_user;
    elsif hold <> a.free_hold then
      update public.billing_accounts set free_hold = hold, updated_at = now() where user_id = p_user;
    end if;
    select * into a from public.billing_accounts where user_id = p_user;
  end if;
  if a.period_start < date_trunc('month', now()) and not private.billing_paid(p_user) then
    -- An account from before this migration without a claim of its own is looked at when its month turns: it keeps
    -- what it has, and is renewed only if its address can be claimed.
    if a.plan = 'free' and a.free_hold is null and not exists (select 1 from public.free_credit_claims where user_id = p_user) then
      hold := private.free_claim(p_user);
      if hold is not null then update public.billing_accounts set free_hold = hold where user_id = p_user; end if;
    end if;
    update public.billing_accounts b
      set balance_micros = case when b.plan = 'free' and b.free_hold is not null then 0 else p.monthly_micros end,
          spent_micros = 0, period_start = date_trunc('month', now()), updated_at = now()
      from public.billing_plans p
      where b.user_id = p_user and p.id = b.plan;
  end if;
  perform private.billing_renew_yearly(p_user);
  select * into a from public.billing_accounts where user_id = p_user;
  return a;
end $$;

-- ---- Payments give credits only where they may ---------------------------------------------------------------------

-- As in 20261212100000_billing_stripe.sql, except that a subscription paid in test mode by someone who is not a tester
-- is kept (for the admin panel) but gives neither a plan nor credits.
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
  if private.billing_allowed(p_user) then
    select p.* into new_plan from public.billing_subscriptions s join public.billing_plans p on p.id = s.plan
      where s.user_id = p_user and s.status in ('active', 'trialing', 'past_due')
      order by p.monthly_micros desc limit 1;
  end if;
  if new_plan.id is null then
    select * into new_plan from public.billing_plans where id = 'free';
  end if;

  if new_plan.id <> a.plan then
    if new_plan.monthly_micros > old_plan.monthly_micros then
      perform private.billing_credit(p_user, 'plan_upgrade', new_plan.monthly_micros - old_plan.monthly_micros, 'stripe',
        'upgrade:' || v_id || ':' || extract(epoch from v_start)::bigint || ':' || new_plan.id);
    elsif new_plan.id = 'free' then
      -- The paid period is over: the balance goes down to what Free gives (0 for a held account), by calendar month.
      perform private.billing_credit(p_user, 'plan_end',
        least(0, (case when a.free_hold is null then new_plan.monthly_micros else 0 end) - (select balance_micros from public.billing_accounts where user_id = p_user)),
        'stripe', 'end:' || v_id || ':' || extract(epoch from v_start)::bigint);
      update public.billing_accounts set period_start = date_trunc('month', now()), spent_micros = 0 where user_id = p_user;
    end if;
    update public.billing_accounts set plan = new_plan.id, updated_at = now() where user_id = p_user;
  end if;
  select * into a from public.billing_accounts where user_id = p_user;
  return jsonb_build_object('plan', a.plan, 'balance_micros', a.balance_micros);
end $$;

-- As in 20261212100000_billing_stripe.sql, except: no credits from a test payment by someone who is not a tester, and
-- none for a plan the account does not have (an invoice for a subscription that gives no plan).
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
  if not private.billing_allowed(p_user) then
    return jsonb_build_object('plan', a.plan, 'balance_micros', a.balance_micros, 'credits', 'not_allowed');
  end if;
  if private.billing_ledger(p_user, 'plan_grant', monthly - a.balance_micros, 'stripe', p_invoice) then
    update public.billing_accounts set spent_micros = 0, period_start = to_timestamp(p_period_start), updated_at = now() where user_id = p_user;
  end if;
  select * into a from public.billing_accounts where user_id = p_user;
  return jsonb_build_object('plan', a.plan, 'balance_micros', a.balance_micros);
end $$;

-- ---- One delivery of an event at a time -------------------------------------------------------------------------

-- Stripe can deliver the same event twice at once. The first delivery claims it for two minutes; another one in that
-- time is told it is handled (Stripe stops retrying). If the first fails, the claim is let go and Stripe's retry
-- handles it.
alter table public.stripe_events add column if not exists claimed_at timestamptz;

create or replace function public.billing_event_begin(p_id text, p_type text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  claimed text;
begin
  insert into public.stripe_events (id, type) values (p_id, p_type) on conflict (id) do nothing;
  update public.stripe_events set claimed_at = now()
    where id = p_id and processed_at is null and (claimed_at is null or claimed_at < now() - interval '2 minutes')
    returning id into claimed;
  return claimed is not null;
end $$;

create or replace function public.billing_event_end(p_id text, p_error text) returns void
language sql security definer set search_path = '' as $$
  update public.stripe_events
  set processed_at = case when p_error is null then now() else null end, error = left(p_error, 500), claimed_at = null
  where id = p_id
$$;

-- ---- Money paid ----------------------------------------------------------------------------------------------------

create table if not exists public.billing_payments (
  -- The Stripe invoice (in_…) or the refund on a charge (refund:ch_…:<amount refunded so far>).
  id text primary key check (length(id) between 3 and 200),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('invoice', 'refund')),
  -- Smallest unit of the currency. A refund is negative.
  amount_cents bigint not null,
  currency text not null check (currency ~ '^[a-z]{3}$'),
  mode text not null check (mode in ('test', 'live')),
  plan text,
  paid_at timestamptz not null default now()
);
create index if not exists billing_payments_user_idx on public.billing_payments (user_id, paid_at desc);
create index if not exists billing_payments_time_idx on public.billing_payments (paid_at desc);
alter table public.billing_payments enable row level security;
revoke all on public.billing_payments from public, anon, authenticated;

-- p_payment: {id, kind, amount_cents, currency, mode, plan, paid_at (epoch seconds)}. Once per id.
create or replace function public.billing_record_payment(p_user uuid, p_payment jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  added text;
begin
  if p_user is null then raise exception 'bad_user' using errcode = '22023'; end if;
  insert into public.billing_payments (id, user_id, kind, amount_cents, currency, mode, plan, paid_at)
  values (p_payment ->> 'id', p_user, p_payment ->> 'kind', (p_payment ->> 'amount_cents')::bigint, lower(p_payment ->> 'currency'),
    p_payment ->> 'mode', p_payment ->> 'plan', coalesce(to_timestamp((p_payment ->> 'paid_at')::bigint), now()))
  on conflict (id) do nothing
  returning id into added;
  return added is not null;
end $$;

-- ---- What the app shows --------------------------------------------------------------------------------------------

-- As in 20261212100000_billing_stripe.sql, plus why Free's credits are held (free_hold) and whether the prices are final.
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
    'subscription', sub, 'plans', plans, 'free_hold', a.free_hold,
    'prices_final', coalesce((select prices_final from public.gateway_limits), false));
end $$;

-- The plans on offer, for the pricing page on the website (signed out) and in the app. Only what is public.
create or replace function public.public_plans() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'plans', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'monthly_micros', monthly_micros,
        'price_month_cents', price_month_cents, 'price_year_cents', price_year_cents, 'currency', currency,
        'requests_per_minute', requests_per_minute, 'max_open_requests', max_open_requests) order by sort)
      from public.billing_plans where available), '[]'::jsonb),
    'prices_final', coalesce((select prices_final from public.gateway_limits), false))
$$;

-- ---- Admin panel ---------------------------------------------------------------------------------------------------

create table if not exists private.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);

create table if not exists private.admin_log (
  id bigint generated always as identity primary key,
  admin_id uuid not null,
  action text not null,
  target text,
  detail jsonb,
  at timestamptz not null default now()
);

create or replace function private.require_admin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null or not exists (select 1 from private.admins where user_id = me) then
    raise exception 'not_admin' using errcode = '42501';
  end if;
  return me;
end $$;

-- Users, plans, subscriptions, revenue, AI costs and margin for the last p_days days (1–366).
create or replace function public.admin_overview(p_days integer default 30) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  since timestamptz;
  days integer := least(greatest(coalesce(p_days, 30), 1), 366);
  result jsonb;
begin
  perform private.require_admin();
  since := date_trunc('day', now()) - make_interval(days => days - 1);
  with
  pay as (select * from public.billing_payments where paid_at >= since),
  use as (select * from public.ai_usage where created_at >= since),
  active_subs as (
    select s.*, p.price_month_cents, p.price_year_cents, p.currency
    from public.billing_subscriptions s join public.billing_plans p on p.id = s.plan
    where s.status in ('active', 'trialing', 'past_due')
  ),
  per_plan as (
    select b.plan,
      count(*) as users,
      coalesce(sum((select coalesce(sum(amount_cents), 0) from pay where pay.user_id = b.user_id)), 0) as revenue_cents,
      coalesce(sum((select coalesce(sum(provider_cost_micros), 0) from use where use.user_id = b.user_id)), 0) as ai_cost_micros,
      coalesce(sum((select coalesce(sum(charged_micros), 0) from use where use.user_id = b.user_id)), 0) as charged_micros
    from public.billing_accounts b group by b.plan
  ),
  series as (
    select d::date as day,
      (select count(*) from auth.users u where u.created_at >= d and u.created_at < d + interval '1 day') as signups,
      (select coalesce(sum(amount_cents), 0) from pay where paid_at >= d and paid_at < d + interval '1 day') as revenue_cents,
      (select coalesce(sum(provider_cost_micros), 0) from use where created_at >= d and created_at < d + interval '1 day') as ai_cost_micros
    from generate_series(since, date_trunc('day', now()), interval '1 day') d
  )
  select jsonb_build_object(
    'days', days,
    'since', since,
    'users', jsonb_build_object(
      'total', (select count(*) from auth.users),
      'new', (select count(*) from auth.users where created_at >= since),
      'confirmed', (select count(*) from auth.users where email_confirmed_at is not null),
      'active', (select count(distinct user_id) from use),
      'free_held', (select coalesce(jsonb_object_agg(free_hold, n), '{}'::jsonb) from (select free_hold, count(*) n from public.billing_accounts where free_hold is not null group by free_hold) h),
      'testers', (select count(*) from public.billing_testers)),
    'subscriptions', jsonb_build_object(
      'by_status', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.billing_subscriptions group by status) s),
      'by_plan', (select coalesce(jsonb_object_agg(plan, n), '{}'::jsonb) from (select plan, count(*) n from active_subs group by plan) s),
      'cancelling', (select count(*) from active_subs where cancel_at_period_end),
      -- What the active subscriptions bring in a month (a yearly price counted as a twelfth), per currency.
      'mrr_cents', (select coalesce(jsonb_object_agg(currency, c), '{}'::jsonb) from (
        select currency, sum(case when billing_interval = 'year' then round(coalesce(price_year_cents, 0) / 12.0) else coalesce(price_month_cents, 0) end)::bigint c
        from active_subs group by currency) m)),
    'revenue', jsonb_build_object(
      'by_currency', (select coalesce(jsonb_object_agg(currency, jsonb_build_object('paid_cents', paid, 'refunded_cents', refunded, 'net_cents', paid + refunded)), '{}'::jsonb)
        from (select currency, coalesce(sum(amount_cents) filter (where kind = 'invoice'), 0) paid, coalesce(sum(amount_cents) filter (where kind = 'refund'), 0) refunded
              from pay group by currency) r),
      'test_mode_cents', (select coalesce(sum(amount_cents), 0) from pay where mode = 'test'),
      'payments', (select count(*) from pay where kind = 'invoice'),
      'refunds', (select count(*) from pay where kind = 'refund')),
    'ai', jsonb_build_object(
      'provider_cost_micros', (select coalesce(sum(provider_cost_micros), 0) from use),
      'estimated_cost_micros', (select coalesce(sum(provider_cost_micros) filter (where cost_estimated), 0) from use),
      'charged_micros', (select coalesce(sum(charged_micros), 0) from use),
      'free_cost_micros', (select coalesce(sum(u.provider_cost_micros), 0) from use u join public.billing_accounts b on b.user_id = u.user_id where b.plan = 'free'),
      'requests', (select count(*) from use),
      'by_provider', (select coalesce(jsonb_agg(jsonb_build_object('provider', provider, 'requests', n, 'cost_micros', c) order by c desc), '[]'::jsonb)
        from (select provider, count(*) n, sum(provider_cost_micros) c from use group by provider) p)),
    -- Net revenue in USD less what the AI companies cost. Other currencies are not converted (shown apart).
    'margin', (select jsonb_build_object(
        'revenue_usd_cents', r, 'ai_cost_usd_cents', round(c / 10000.0)::bigint, 'margin_usd_cents', r - round(c / 10000.0)::bigint,
        'margin_percent', case when r > 0 then round(100.0 * (r - c / 10000.0) / r, 1) end)
      from (select (select coalesce(sum(amount_cents), 0) from pay where currency = 'usd') r, (select coalesce(sum(provider_cost_micros), 0) from use) c) x),
    'per_plan', (select coalesce(jsonb_agg(jsonb_build_object('plan', plan, 'users', users, 'revenue_cents', revenue_cents, 'ai_cost_micros', ai_cost_micros,
        'charged_micros', charged_micros, 'margin_usd_cents', revenue_cents - round(ai_cost_micros / 10000.0)::bigint) order by plan), '[]'::jsonb) from per_plan),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'signups', signups, 'revenue_cents', revenue_cents, 'ai_cost_micros', ai_cost_micros) order by day), '[]'::jsonb) from series),
    'limits', (select jsonb_build_object('monthly_cap_micros', monthly_cap_micros, 'free_cap_micros', free_cap_micros, 'free_claims_per_day', free_claims_per_day, 'prices_final', prices_final) from public.gateway_limits),
    'spend_this_month', (select jsonb_build_object('provider_micros', provider_micros, 'free_micros', free_micros) from public.gateway_spend where period = date_trunc('month', now())::date),
    'alerts', jsonb_build_object(
      'two_active_subscriptions', (select coalesce(jsonb_agg(user_id), '[]'::jsonb) from (select user_id from active_subs group by user_id having count(*) > 1) d),
      'past_due', (select count(*) from public.billing_subscriptions where status in ('past_due', 'unpaid')),
      'failed_events', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'type', type, 'error', error, 'received_at', received_at) order by received_at desc), '[]'::jsonb)
        from (select * from public.stripe_events where processed_at is null and received_at < now() - interval '5 minutes' order by received_at desc limit 20) e),
      'test_payments_without_tester', (select count(*) from public.billing_subscriptions s
        where s.status in ('active', 'trialing', 'past_due') and not private.billing_allowed(s.user_id)))
  ) into result;
  return result;
end $$;

-- People, newest first, or those whose e-mail or username contains p_search.
create or replace function public.admin_users(p_search text default null, p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  s text := nullif(trim(coalesce(p_search, '')), '');
begin
  perform private.require_admin();
  return (select coalesce(jsonb_agg(row_to_json(r)::jsonb order by r.created_at desc), '[]'::jsonb) from (
    select u.id, u.email, u.created_at, u.email_confirmed_at is not null as confirmed, p.username,
      coalesce(b.plan, 'free') as plan, b.balance_micros, b.spent_micros, b.free_hold,
      exists (select 1 from public.billing_testers t where t.user_id = u.id) as tester,
      (select status from public.billing_subscriptions x where x.user_id = u.id order by (x.status in ('active', 'trialing', 'past_due')) desc, x.updated_at desc limit 1) as subscription,
      (select coalesce(sum(amount_cents), 0) from public.billing_payments m where m.user_id = u.id) as paid_cents,
      (select coalesce(sum(provider_cost_micros), 0) from public.ai_usage a where a.user_id = u.id and a.created_at > now() - interval '30 days') as ai_cost_30d_micros,
      (select max(created_at) from public.ai_usage a where a.user_id = u.id) as last_ai_use
    from auth.users u
    left join public.billing_accounts b on b.user_id = u.id
    left join public.profiles p on p.user_id = u.id
    where s is null or u.email ilike '%' || s || '%' or p.username ilike '%' || s || '%' or u.id::text = s
    order by u.created_at desc
    limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
  ) r);
end $$;

-- One person: account, subscriptions, payments, credit ledger and AI use by model (30 days).
create or replace function public.admin_user(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return jsonb_build_object(
    'user', (select jsonb_build_object('id', u.id, 'email', u.email, 'created_at', u.created_at, 'confirmed', u.email_confirmed_at is not null,
        'username', (select username from public.profiles where user_id = u.id),
        'tester', exists (select 1 from public.billing_testers t where t.user_id = u.id),
        'free_claim', (select email_key from public.free_credit_claims c where c.user_id = u.id))
      from auth.users u where u.id = p_user),
    'account', (select to_jsonb(b) from public.billing_accounts b where b.user_id = p_user),
    'subscriptions', (select coalesce(jsonb_agg(to_jsonb(s) order by s.updated_at desc), '[]'::jsonb) from public.billing_subscriptions s where s.user_id = p_user),
    'payments', (select coalesce(jsonb_agg(to_jsonb(m) order by m.paid_at desc), '[]'::jsonb) from public.billing_payments m where m.user_id = p_user),
    'ledger', (select coalesce(jsonb_agg(to_jsonb(l) order by l.created_at desc), '[]'::jsonb) from (select * from public.credit_ledger where user_id = p_user order by created_at desc limit 50) l),
    'usage', (select coalesce(jsonb_agg(jsonb_build_object('provider', provider, 'model', model, 'requests', n, 'cost_micros', c, 'charged_micros', ch) order by c desc), '[]'::jsonb)
      from (select provider, model, count(*) n, sum(provider_cost_micros) c, sum(charged_micros) ch from public.ai_usage
            where user_id = p_user and created_at > now() - interval '30 days' group by provider, model) x));
end $$;

-- Who may pay in Stripe's test mode.
create or replace function public.admin_set_tester(p_user uuid, p_on boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := private.require_admin();
begin
  if not exists (select 1 from auth.users where id = p_user) then raise exception 'unknown_user' using errcode = '22023'; end if;
  if p_on then
    insert into public.billing_testers (user_id) values (p_user) on conflict do nothing;
  else
    delete from public.billing_testers where user_id = p_user;
  end if;
  insert into private.admin_log (admin_id, action, target, detail) values (me, 'set_tester', p_user::text, jsonb_build_object('on', p_on));
  return p_on;
end $$;

-- Takes Free's credits from an account that misuses them (or gives them back). Paid plans are not affected.
create or replace function public.admin_hold_free(p_user uuid, p_hold boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := private.require_admin();
  a public.billing_accounts;
begin
  a := public.gateway_account(p_user);
  if p_hold then
    update public.billing_accounts set free_hold = 'admin',
      balance_micros = case when plan = 'free' then 0 else balance_micros end, updated_at = now()
    where user_id = p_user;
  else
    update public.billing_accounts set free_hold = 'unconfirmed', updated_at = now() where user_id = p_user and free_hold = 'admin';
    perform public.gateway_account(p_user);  -- looked at again: the address's claim decides
  end if;
  insert into private.admin_log (admin_id, action, target, detail) values (me, 'hold_free', p_user::text, jsonb_build_object('hold', p_hold));
  return (select jsonb_build_object('free_hold', free_hold, 'balance_micros', balance_micros) from public.billing_accounts where user_id = p_user);
end $$;

create or replace function public.admin_block_domain(p_domain text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := private.require_admin();
  d text := lower(trim(coalesce(p_domain, '')));
begin
  if d !~ '^[a-z0-9.-]+\.[a-z]{2,}$' then raise exception 'bad_domain' using errcode = '22023'; end if;
  insert into private.blocked_email_domains (domain) values (d) on conflict do nothing;
  insert into private.admin_log (admin_id, action, target) values (me, 'block_domain', d);
  return true;
end $$;

-- Optional: Supabase's "Before User Created" auth hook (Dashboard → Authentication → Hooks). Refuses sign-ups from
-- throwaway domains before the account exists. Free credits are protected without it (private.free_claim).
create or replace function public.hook_before_user_created(event jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_domain text := lower(split_part(coalesce(event -> 'user' ->> 'email', ''), '@', 2));
begin
  if v_domain <> '' and exists (select 1 from private.blocked_email_domains b where b.domain = v_domain) then
    return jsonb_build_object('error', jsonb_build_object('http_code', 400, 'message', 'Please sign up with a permanent e-mail address.'));
  end if;
  return '{}'::jsonb;
end $$;

-- ---- Grants --------------------------------------------------------------------------------------------------------

revoke all on function private.email_key(text) from public, anon, authenticated;
revoke all on function private.free_claim(uuid) from public, anon, authenticated;
revoke all on function private.billing_allowed(uuid) from public, anon, authenticated;
revoke all on function private.require_admin() from public, anon, authenticated;
revoke all on function public.billing_is_tester(uuid) from public, anon, authenticated;
revoke all on function public.billing_record_payment(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.billing_sync_subscription(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.billing_invoice_paid(uuid, text, text, bigint) from public, anon, authenticated;
revoke all on function public.gateway_account(uuid) from public, anon, authenticated;
revoke all on function public.hook_before_user_created(jsonb) from public, anon, authenticated;
grant execute on function public.billing_is_tester(uuid) to service_role;
grant execute on function public.billing_record_payment(uuid, jsonb) to service_role;
grant execute on function public.billing_sync_subscription(uuid, jsonb) to service_role;
grant execute on function public.billing_invoice_paid(uuid, text, text, bigint) to service_role;
revoke all on function public.my_ai_billing() from public, anon;
grant execute on function public.my_ai_billing() to authenticated;
revoke all on function public.public_plans() from public;
grant execute on function public.public_plans() to anon, authenticated;
-- The admin functions check private.admins themselves; anyone else gets not_admin.
revoke all on function public.admin_overview(integer) from public, anon;
revoke all on function public.admin_users(text, integer, integer) from public, anon;
revoke all on function public.admin_user(uuid) from public, anon;
revoke all on function public.admin_set_tester(uuid, boolean) from public, anon;
revoke all on function public.admin_hold_free(uuid, boolean) from public, anon;
revoke all on function public.admin_block_domain(text) from public, anon;
grant execute on function public.admin_overview(integer) to authenticated;
grant execute on function public.admin_users(text, integer, integer) to authenticated;
grant execute on function public.admin_user(uuid) to authenticated;
grant execute on function public.admin_set_tester(uuid, boolean) to authenticated;
grant execute on function public.admin_hold_free(uuid, boolean) to authenticated;
grant execute on function public.admin_block_domain(text) to authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;
    grant usage on schema private to supabase_auth_admin;
    grant select on private.blocked_email_domains to supabase_auth_admin;
  end if;
end $$;
