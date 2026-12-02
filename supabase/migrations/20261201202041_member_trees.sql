-- One agent tree per member of a shared project (was: one tree per project).
--
-- Each member has their own Manager and agents inside the shared project. Everyone in the project reads
-- every member's tree (to show it on the canvas, read-only); only the member themself changes their own
-- tree, through save_member_tree, with the version the change was based on. Ownership is enforced by the
-- table itself (a trigger), so any function that writes it, now or later, is covered.
--
-- Existing trees: project_trees (one shared tree per project) is kept as it is and becomes read-only. It
-- is not copied to anyone: who it belongs to is not known, so each member can see it as a reference and
-- may choose in the app to start their own tree from it.
--
-- Safe to run again: every object is created only if it is missing, or replaced with the same definition.

create table if not exists public.member_trees (
  project_id uuid not null references public.shared_projects (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  tree jsonb not null check (jsonb_typeof(tree) = 'object' and jsonb_typeof(tree -> 'nodes') = 'array' and jsonb_typeof(tree -> 'edges') = 'array'),
  version integer not null default 1 check (version >= 1),
  updated_at timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index if not exists member_trees_user_id_idx on public.member_trees (user_id);

alter table public.member_trees enable row level security;
revoke all on public.member_trees from anon, authenticated;
grant select on public.member_trees to authenticated;
drop policy if exists "Members read the project's trees" on public.member_trees;
create policy "Members read the project's trees" on public.member_trees
  for select to authenticated using (private.is_project_member(project_id));

-- A signed-in caller writes only their own row, and only while they are a member of the project.
create or replace function private.member_tree_owner_only() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null then return new; end if;
  if new.user_id <> (select auth.uid()) or (tg_op = 'UPDATE' and old.user_id <> new.user_id) then
    raise exception 'not_tree_owner' using errcode = '42501';
  end if;
  if not private.is_project_member(new.project_id) then
    raise exception 'not_project_member' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists member_trees_owner_only on public.member_trees;
create trigger member_trees_owner_only before insert or update on public.member_trees
  for each row execute function private.member_tree_owner_only();

-- Viewers read but never write, like the other project tables.
drop trigger if exists member_trees_no_viewers on public.member_trees;
create trigger member_trees_no_viewers before insert or update on public.member_trees
  for each row execute function private.deny_viewer_writes();

-- Saves the caller's own tree when p_base_version is the version stored now (0 when there is none yet).
-- Returns 'saved' with the new version, or 'conflict' with the stored version and tree (the same account
-- changed it from another computer meanwhile).
create or replace function public.save_member_tree(p_project_id uuid, p_tree jsonb, p_base_version integer)
returns table (outcome text, version integer, tree jsonb, updated_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := (select auth.uid());
  v_row public.member_trees%rowtype;
begin
  if v_me is null or not private.is_project_member(p_project_id) then
    raise exception 'not_project_member' using errcode = '42501';
  end if;
  if private.is_project_viewer(p_project_id) then
    raise exception 'You can view this project but not change it. Ask the owner for editor access.' using errcode = '42501';
  end if;
  if p_tree is null or jsonb_typeof(p_tree) <> 'object' or jsonb_typeof(p_tree -> 'nodes') <> 'array' or jsonb_typeof(p_tree -> 'edges') <> 'array' then
    raise exception 'invalid_tree' using errcode = '22023';
  end if;
  if octet_length(p_tree::text) > 524288 or jsonb_array_length(p_tree -> 'nodes') > 500 or jsonb_array_length(p_tree -> 'edges') > 2000 then
    raise exception 'tree_too_large' using errcode = '22023';
  end if;
  if p_base_version is null or p_base_version < 0 then
    raise exception 'invalid_version' using errcode = '22023';
  end if;

  select * into v_row from public.member_trees t where t.project_id = p_project_id and t.user_id = v_me for update;
  if not found then
    if p_base_version <> 0 then
      return query select 'conflict'::text, 0, null::jsonb, null::timestamptz;
      return;
    end if;
    insert into public.member_trees (project_id, user_id, tree, version)
      values (p_project_id, v_me, p_tree, 1)
      on conflict (project_id, user_id) do nothing
      returning * into v_row;
    if v_row.project_id is null then
      select * into v_row from public.member_trees t where t.project_id = p_project_id and t.user_id = v_me;
      return query select 'conflict'::text, v_row.version, v_row.tree, v_row.updated_at;
      return;
    end if;
    return query select 'saved'::text, v_row.version, null::jsonb, v_row.updated_at;
    return;
  end if;

  if v_row.version <> p_base_version then
    return query select 'conflict'::text, v_row.version, v_row.tree, v_row.updated_at;
    return;
  end if;
  update public.member_trees t set tree = p_tree, version = t.version + 1, updated_at = now()
    where t.project_id = p_project_id and t.user_id = v_me
    returning * into v_row;
  return query select 'saved'::text, v_row.version, null::jsonb, v_row.updated_at;
end;
$$;

-- Teammates see a change at once: "member_tree_changed" on the project's private topic (members only).
create or replace function private.announce_member_tree_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(
    jsonb_build_object('user_id', coalesce(new.user_id, old.user_id), 'version', coalesce(new.version, 0)),
    'member_tree_changed',
    'teams:' || coalesce(new.project_id, old.project_id)::text || ':briefs',
    true
  );
  return null;
end;
$$;
drop trigger if exists member_trees_announce on public.member_trees;
create trigger member_trees_announce after insert or update or delete on public.member_trees
  for each row execute function private.announce_member_tree_change();

-- The one shared tree per project becomes a read-only reference: nobody saves it any more (members still
-- read it, under its existing policy). The function stays, so an older app gets a clear refusal.
create or replace function public.save_project_tree(p_project_id uuid, p_tree jsonb, p_base_version integer)
returns table (outcome text, version integer, tree jsonb, updated_by uuid, updated_at timestamptz)
language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'project_tree_read_only' using errcode = '42501';
end;
$$;

revoke all on function private.member_tree_owner_only(), private.announce_member_tree_change() from public, anon, authenticated;
revoke all on function public.save_member_tree(uuid, jsonb, integer) from public, anon;
grant execute on function public.save_member_tree(uuid, jsonb, integer) to authenticated;
