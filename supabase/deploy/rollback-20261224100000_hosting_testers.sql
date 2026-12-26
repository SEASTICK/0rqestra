-- Takes back 20261224100000_hosting_testers.sql: hosting_check is as 20261223100000 made it, and nobody is a tester.
-- The audit rows about testers stay (nothing may delete them), so the constraint keeps their two event names.
begin;

create or replace function public.hosting_check(p_owner uuid, p_project text, p_user uuid default null, p_token_hash bytea default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  h record;
begin
  select access, shared_project_id, epoch into h from public.hosted_projects where owner_id = p_owner and project_id = p_project;
  if not found then return jsonb_build_object('allow', false, 'epoch', 0, 'reason', 'unknown'); end if;
  if p_user is not null and p_user = p_owner and private.hosting_owner_active(p_owner, p_project) then return jsonb_build_object('allow', true, 'epoch', h.epoch, 'reason', 'owner'); end if;
  if h.access = 'public' then return jsonb_build_object('allow', true, 'epoch', h.epoch, 'reason', 'public'); end if;
  if h.access = 'shared' and p_user is not null and exists (
    select 1 from public.shared_projects sp join public.team_members m on m.team_id = sp.team_id
    where sp.id = h.shared_project_id and m.user_id = p_user
  ) then return jsonb_build_object('allow', true, 'epoch', h.epoch, 'reason', 'member'); end if;
  if p_token_hash is not null and exists (
    select 1 from public.hosting_links l
    where l.owner_id = p_owner and l.project_id = p_project and l.token_hash = p_token_hash and l.revoked_at is null and l.expires_at > now()
  ) then return jsonb_build_object('allow', true, 'epoch', h.epoch, 'reason', 'link'); end if;
  return jsonb_build_object('allow', false, 'epoch', h.epoch, 'reason', 'denied');
end $$;

drop function if exists public.hosting_add_tester(text, uuid, text);
drop function if exists public.hosting_remove_tester(uuid, text, uuid);
drop function if exists public.hosting_testing();
drop table if exists public.hosting_testers;
drop function if exists private.hosting_testers_on();
alter table private.hosting_settings drop column if exists testers;

commit;
