-- Testers (docs/plan-moln-och-multiplayer.md, P2): a person who may open and use one hosted project, and nothing else.
-- Applied to Dev on 2026-12-24 with Philip's approval. Not for Commercial (supabase/migration-environments.json).
--
-- A tester is deliberately NOT a team member. Every other rule in this database (files, chats, agents, logs, secrets,
-- hosting controls) asks for membership, so a tester is refused by all of them without any of them changing. The only
-- thing that reads this table for access is hosting_check, which the hosting gateway asks for every request and again
-- every few seconds on open connections. Only friends can be testers, and ending the friendship ends the access.
-- Safe to run more than once.

create table if not exists public.hosting_testers (
  owner_id uuid not null,
  project_id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  -- What the tester's app calls the project: the hosting itself has no name.
  name text not null check (char_length(name) between 1 and 80 and name !~ '[[:cntrl:]]'),
  added_at timestamptz not null default now(),
  primary key (owner_id, project_id, user_id),
  foreign key (owner_id, project_id) references public.hosted_projects (owner_id, project_id) on delete cascade,
  check (user_id <> owner_id)
);
create index if not exists hosting_testers_user on public.hosting_testers (user_id);

alter table public.hosting_testers enable row level security;
drop policy if exists hosting_testers_owner on public.hosting_testers;
create policy hosting_testers_owner on public.hosting_testers for select to authenticated
  using (owner_id = auth.uid() and private.hosting_owner_active(owner_id, project_id));
revoke all on public.hosting_testers from public, anon, authenticated;
grant select on public.hosting_testers to authenticated;

alter table public.hosting_audit drop constraint if exists hosting_audit_event_check;
alter table public.hosting_audit add constraint hosting_audit_event_check
  check (event in ('access_changed', 'link_created', 'link_revoked', 'links_revoked_all', 'shared_request', 'secret_set', 'secret_removed', 'project_deleted', 'tester_added', 'tester_removed'));

-- Testers are OFF until someone turns them on (as hosting itself was). Turn on only when the worker that serves only approved
-- files (apps/cloud/src/hosting/publish.ts) is the one running: an older worker hands a tester a static project's whole folder.
--   update private.hosting_settings set testers = true;
alter table private.hosting_settings add column if not exists testers boolean not null default false;

create or replace function private.hosting_testers_on() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select testers from private.hosting_settings where id), false);
$$;
revoke all on function private.hosting_testers_on() from public, anon, authenticated;

create or replace function public.hosting_add_tester(p_project text, p_user uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'not_signed_in'; end if;
  if not private.hosting_testers_on() then raise exception 'hosting_testers_off'; end if;
  perform 1 from public.hosted_projects where owner_id = me and project_id = p_project for update;
  if not found or not private.hosting_owner_active(me, p_project) then raise exception 'unknown_hosted_project'; end if;
  if p_user is null or p_user = me or not private.are_friends(me, p_user) then raise exception 'hosting_not_a_friend'; end if;
  if (select count(*) from public.hosting_testers t where t.owner_id = me and t.project_id = p_project and t.user_id <> p_user) >= 50 then
    raise exception 'hosting_too_many_testers';
  end if;
  insert into public.hosting_testers (owner_id, project_id, user_id, name) values (me, p_project, p_user, btrim(p_name))
  on conflict (owner_id, project_id, user_id) do update set name = excluded.name;
  insert into public.hosting_audit (owner_id, project_id, actor, event, detail)
  values (me, p_project, me, 'tester_added', jsonb_build_object('user', p_user));
end $$;

-- By the owner, or by the tester themselves. Raises the epoch, so what is open is looked at again at once.
create or replace function public.hosting_remove_tester(p_owner uuid, p_project text, p_user uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then raise exception 'not_signed_in'; end if;
  if me <> p_user and not (me = p_owner and private.hosting_owner_active(p_owner, p_project)) then return false; end if;
  delete from public.hosting_testers where owner_id = p_owner and project_id = p_project and user_id = p_user;
  if not found then return false; end if;
  update public.hosted_projects set epoch = epoch + 1, updated_at = now() where owner_id = p_owner and project_id = p_project;
  insert into public.hosting_audit (owner_id, project_id, actor, event, detail)
  values (p_owner, p_project, me, 'tester_removed', jsonb_build_object('user', p_user));
  return true;
end $$;

-- What I am a tester of.
create or replace function public.hosting_testing()
returns table (owner_id uuid, project_id text, name text, owner_name text)
language sql stable security definer set search_path = '' as $$
  select t.owner_id, t.project_id, t.name, p.username
  from public.hosting_testers t
  left join public.profiles p on p.user_id = t.owner_id
  where t.user_id = auth.uid() and private.hosting_testers_on() and private.are_friends(t.owner_id, t.user_id) and private.hosting_owner_active(t.owner_id, t.project_id)
  order by t.added_at;
$$;

-- As 20261223100000 made it, plus the 'tester' answer.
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
  if p_user is not null and private.hosting_testers_on() and exists (
    select 1 from public.hosting_testers t where t.owner_id = p_owner and t.project_id = p_project and t.user_id = p_user
  ) and private.are_friends(p_owner, p_user) and private.hosting_owner_active(p_owner, p_project)
    then return jsonb_build_object('allow', true, 'epoch', h.epoch, 'reason', 'tester'); end if;
  if p_token_hash is not null and exists (
    select 1 from public.hosting_links l
    where l.owner_id = p_owner and l.project_id = p_project and l.token_hash = p_token_hash and l.revoked_at is null and l.expires_at > now()
  ) then return jsonb_build_object('allow', true, 'epoch', h.epoch, 'reason', 'link'); end if;
  return jsonb_build_object('allow', false, 'epoch', h.epoch, 'reason', 'denied');
end $$;

revoke all on function public.hosting_add_tester(text, uuid, text), public.hosting_remove_tester(uuid, text, uuid), public.hosting_testing()
  from public, anon, authenticated;
grant execute on function public.hosting_add_tester(text, uuid, text), public.hosting_remove_tester(uuid, text, uuid), public.hosting_testing()
  to authenticated;
