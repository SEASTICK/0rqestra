-- Orqestra AI, third step (docs/orqestra-ai.md): a hard cap per Tool Engine run. Not applied to any project yet.
--
-- The app sends each request of a run with the run's id and its cap (metadata.run_id, metadata.run_budget_micros).
-- The reservation refuses a request with 'run_budget' when what the run has held and been charged, plus this
-- request's hold, would go over the cap. The check runs under the person's account lock (lock step 1), like every
-- other reservation and settlement of theirs, so parallel agents cannot overspend the run together.
-- The cap only ever narrows what the person's credits, own budget and project budget already allow.

alter table public.gateway_holds add column run_id uuid;
create index gateway_holds_run on public.gateway_holds (user_id, run_id) where run_id is not null;

drop function public.gateway_reserve(uuid, text, text, text, bigint, bigint, text, text);

-- As before, plus the run: a request of a Tool Engine run (p_run) counts against that run's own cap (p_run_cap, what the
-- person is charged). The run's use is what is held for its open requests plus what its settled ones were charged,
-- read under the account lock, so requests of the same run at the same time can never go over the cap together.
create function public.gateway_reserve(p_user uuid, p_provider text, p_model text, p_project text, p_micros bigint, p_provider_micros bigint,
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

revoke all on function public.gateway_reserve(uuid, text, text, text, bigint, bigint, text, text, uuid, bigint) from public, anon, authenticated;
grant execute on function public.gateway_reserve(uuid, text, text, text, bigint, bigint, text, text, uuid, bigint) to service_role;
