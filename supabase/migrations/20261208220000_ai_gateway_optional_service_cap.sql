-- Disable the old shared service-wide test ceiling. NULL means no global cap;
-- the operator may still set an emergency cap. Keep the separately funded free
-- subsidy, all account/project/run budgets, rates, credit holds and accounting.
alter table public.gateway_limits alter column monthly_cap_micros drop not null;
update public.gateway_limits set monthly_cap_micros = null, updated_at = now();

create or replace function public.gateway_set_limits(p_monthly_cap bigint, p_free_cap bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if (p_monthly_cap is not null and p_monthly_cap < 0) or p_free_cap is null or p_free_cap < 0
    or (p_monthly_cap is not null and p_free_cap > p_monthly_cap) then
    raise exception 'invalid_limits' using errcode = '22023';
  end if;
  update public.gateway_limits set monthly_cap_micros = p_monthly_cap, free_cap_micros = p_free_cap, updated_at = now();
  return (select jsonb_build_object('monthly_cap_micros', monthly_cap_micros, 'free_cap_micros', free_cap_micros) from public.gateway_limits);
end $$;

-- A genuinely zero-cost reservation must not be refused by either spending cap.
create or replace function public.gateway_reserve(p_user uuid, p_provider text, p_model text, p_project text, p_micros bigint, p_provider_micros bigint,
  p_agent text default null, p_task text default null, p_run uuid default null, p_run_cap bigint default null) returns jsonb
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
  run_used bigint;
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
  if refuse is null and p_run is not null and p_run_cap is not null then
    select coalesce(sum(case when h.settled_at is null then h.held_micros else coalesce(u.charged_micros, 0) end), 0) into run_used
      from public.gateway_holds h left join public.ai_usage u on u.hold_id = h.id
      where h.user_id = p_user and h.run_id = p_run;
    if run_used + p_micros > p_run_cap then refuse := 'run_budget'; end if;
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
    if p_provider_micros > 0 and l.monthly_cap_micros is not null and s.provider_micros + p_provider_micros > l.monthly_cap_micros then
      refuse := 'service_cap';
    elsif p_provider_micros > 0 and a.plan = 'free' and s.free_micros + p_provider_micros > l.free_cap_micros then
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
  insert into public.gateway_holds (user_id, plan, provider, model, project_id, held_micros, held_provider_micros, period_start, agent, task, project_budget, run_id)
    values (p_user, a.plan, p_provider, p_model, p_project, p_micros, p_provider_micros, a.period_start,
      case when p_agent ~ '^[A-Za-z0-9 ._-]{1,60}$' then p_agent end, case when p_task ~ '^[A-Za-z0-9._:-]{1,80}$' then p_task end,
      -- Only a budget of the same month: a project budget's month starts with the account's.
      case when pb is not null and b.period_start = a.period_start then pb end,
      case when p_run_cap is not null then p_run end)
    returning id into hold;                                              -- lock step 3 (a new row)
  update public.billing_accounts
    set balance_micros = balance_micros - p_micros, spent_micros = spent_micros + p_micros, updated_at = now()
    where user_id = p_user;
  return jsonb_build_object('ok', true, 'hold_id', hold, 'balance_micros', a.balance_micros - p_micros, 'plan', a.plan);
end $$;

-- CREATE OR REPLACE preserves the grants; explicitly retain service-role-only access.
revoke all on function public.gateway_set_limits(bigint, bigint) from public, anon, authenticated;
grant execute on function public.gateway_set_limits(bigint, bigint) to service_role;
revoke all on function public.gateway_reserve(uuid, text, text, text, bigint, bigint, text, text, uuid, bigint) from public, anon, authenticated;
grant execute on function public.gateway_reserve(uuid, text, text, text, bigint, bigint, text, text, uuid, bigint) to service_role;
