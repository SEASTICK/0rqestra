-- One shared project, one work tree, one repository for every member.
--
-- * shared_projects gains the branch everyone works against (default 'main') and the repository's
--   clone URL (derived from owner/name, so it can never point anywhere else). The app clones that URL
--   with each user's own Git sign-in; the database only says which repository it is.
-- * project_trees holds the project's agent tree (nodes and edges) once per shared project. Members
--   read it; editors and the owner change it only through save_project_tree, which takes the version
--   the change was based on. A change based on an older version is refused with the current tree, so
--   the app can merge both people's edits instead of overwriting them.
-- * Every change is announced as "tree_changed" on the project's existing private topic
--   (teams:<project>:briefs), which only members may join.

alter table public.shared_projects
  add column default_branch text not null default 'main'
    check (default_branch ~ '^[A-Za-z0-9._/-]{1,200}$' and default_branch not like '%..%' and default_branch not like '/%' and default_branch not like '%/'),
  add column repo_url text generated always as ('https://github.com/' || repo_owner || '/' || repo_name || '.git') stored;

-- The owner may set the branch (the app sets it from the repository's default branch when the project
-- is registered); the existing "Owners rename projects" policy limits updates to the owner.
grant update (name, default_branch) on public.shared_projects to authenticated;

create table public.project_trees (
  project_id uuid primary key references public.shared_projects (id) on delete cascade,
  tree jsonb not null check (jsonb_typeof(tree) = 'object' and jsonb_typeof(tree -> 'nodes') = 'array' and jsonb_typeof(tree -> 'edges') = 'array'),
  version integer not null default 1 check (version >= 1),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
create index project_trees_updated_by_idx on public.project_trees (updated_by);

alter table public.project_trees enable row level security;
revoke all on public.project_trees from anon, authenticated;
grant select on public.project_trees to authenticated;
create policy "Members read their project's tree" on public.project_trees
  for select to authenticated using (private.is_project_member(project_id));

-- Viewers read but never write, like the other project tables.
create trigger project_trees_no_viewers before insert or update on public.project_trees
  for each row execute function private.deny_viewer_writes();

-- Saves the tree when p_base_version is the version stored now (0 when there is none yet).
-- Returns outcome 'saved' with the new version, or 'conflict' with the stored version and tree.
create function public.save_project_tree(p_project_id uuid, p_tree jsonb, p_base_version integer)
returns table (outcome text, version integer, tree jsonb, updated_by uuid, updated_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.project_trees%rowtype;
begin
  if (select auth.uid()) is null or not private.is_project_member(p_project_id) then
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

  select * into v_row from public.project_trees t where t.project_id = p_project_id for update;
  if not found then
    if p_base_version <> 0 then
      return query select 'conflict'::text, 0, null::jsonb, null::uuid, null::timestamptz;
      return;
    end if;
    insert into public.project_trees (project_id, tree, version, updated_by)
      values (p_project_id, p_tree, 1, auth.uid())
      on conflict (project_id) do nothing
      returning * into v_row;
    if v_row.project_id is null then
      -- Someone saved the first version at the same moment.
      select * into v_row from public.project_trees t where t.project_id = p_project_id;
      return query select 'conflict'::text, v_row.version, v_row.tree, v_row.updated_by, v_row.updated_at;
      return;
    end if;
    return query select 'saved'::text, v_row.version, null::jsonb, v_row.updated_by, v_row.updated_at;
    return;
  end if;

  if v_row.version <> p_base_version then
    return query select 'conflict'::text, v_row.version, v_row.tree, v_row.updated_by, v_row.updated_at;
    return;
  end if;
  update public.project_trees t set tree = p_tree, version = t.version + 1, updated_by = auth.uid(), updated_at = now()
    where t.project_id = p_project_id
    returning * into v_row;
  return query select 'saved'::text, v_row.version, null::jsonb, v_row.updated_by, v_row.updated_at;
end;
$$;

create function private.announce_tree_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(
    jsonb_build_object('version', coalesce(new.version, 0)),
    'tree_changed',
    'teams:' || coalesce(new.project_id, old.project_id)::text || ':briefs',
    true
  );
  return null;
end;
$$;
create trigger project_trees_announce after insert or update or delete on public.project_trees
  for each row execute function private.announce_tree_change();

revoke all on function private.announce_tree_change() from public, anon, authenticated;
revoke all on function public.save_project_tree(uuid, jsonb, integer) from public, anon;
grant execute on function public.save_project_tree(uuid, jsonb, integer) to authenticated;
