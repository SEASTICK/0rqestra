-- Project access levels: owner, editor (stored as 'member', as before) and viewer.
-- A viewer sees the shared project, its briefs, checklist and team chat, and may chat, but cannot reserve
-- work, publish briefs, change the checklist or invite people. Only the owner changes someone's level.
-- The checks are triggers on the tables, so every function that writes them (now and later) is covered.

alter table public.team_members drop constraint if exists team_members_role_check;
alter table public.team_members add constraint team_members_role_check check (role in ('owner', 'member', 'viewer'));

create function private.is_project_viewer(p_project_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.shared_projects p
    join public.team_members m on m.team_id = p.team_id
    where p.id = p_project_id and m.user_id = (select auth.uid()) and m.role = 'viewer'
  );
$$;

create function private.deny_viewer_writes() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- No signed-in caller (maintenance inside the database): nothing to check.
  if (select auth.uid()) is null then return new; end if;
  if private.is_project_viewer(new.project_id) then
    raise exception 'You can view this project but not change it. Ask the owner for editor access.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger task_reservations_no_viewers before insert or update on public.task_reservations
  for each row execute function private.deny_viewer_writes();
create trigger work_briefs_no_viewers before insert or update on public.work_briefs
  for each row execute function private.deny_viewer_writes();
create trigger checklist_items_no_viewers before insert or update on public.checklist_items
  for each row execute function private.deny_viewer_writes();
create trigger project_invites_no_viewers before insert on public.project_invites
  for each row execute function private.deny_viewer_writes();

-- The owner sets a member's level: editor ('member') or viewer. Ownership itself moves with
-- transfer_team_ownership, never here.
create function public.set_member_role(p_team_id uuid, p_user_id uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_role not in ('member', 'viewer') then
    raise exception 'Choose editor or viewer.' using errcode = '22023';
  end if;
  if not private.is_team_owner(p_team_id) then
    raise exception 'Only the owner can change who may edit.' using errcode = '42501';
  end if;
  if p_user_id = (select auth.uid()) then
    raise exception 'The owner keeps full access. Make someone else the owner first.' using errcode = '22023';
  end if;
  update public.team_members set role = p_role
    where team_id = p_team_id and user_id = p_user_id and role <> 'owner';
  if not found then
    raise exception 'That person is not an editor or viewer in this team.' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.set_member_role(uuid, uuid, text) from public, anon;
grant execute on function public.set_member_role(uuid, uuid, text) to authenticated;
revoke all on function private.is_project_viewer(uuid) from public, anon;
revoke all on function private.deny_viewer_writes() from public, anon;
