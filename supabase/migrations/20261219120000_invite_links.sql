-- 0rqestra: invite a teammate with a link (docs/inbjudan-med-lank-plan.md, part 1: the database).
--
-- A link is the same invitation code as before (24 random hex digits, only its sha256 is stored, redeemed with
-- redeem_invitation), with three differences, so there is no second mechanism:
-- * it is not tied to an email address (email is null) but to one shared project (project_id);
-- * it can be used up to max_uses times (1 by default, at most 10), counted in uses under the same row lock;
-- * it is only allowed for a project that is alone in its team, so membership never opens other projects.
--
-- Rules (the acting user is always auth.uid()):
-- * Only the owner of the project's team creates a link. Anyone else, and an unknown project, get project_not_found.
-- * Valid 1 to 168 hours (72 by default). At most 20 active links per team. Revoking is the existing revoke_invitation.
-- * Redeeming needs a signed-in account with a confirmed email address, like every redemption. A link names no one,
--   so any such account that holds the code may join, as a member. Nothing is readable before sign-in (no anon grant).
-- * An unknown code, a revoked, used up or expired link, and a team that gained another project meanwhile are refused.
-- * People already in the team do not use up a use.

alter table public.team_invitations
  alter column email drop not null,
  add column project_id uuid references public.shared_projects (id) on delete cascade,
  add column max_uses integer not null default 1 check (max_uses between 1 and 10),
  add column uses integer not null default 0 check (uses >= 0),
  add constraint team_invitations_email_or_link check ((email is not null and project_id is null) or (email is null and project_id is not null)),
  add constraint team_invitations_uses_within_max check (uses <= max_uses);
create index team_invitations_project_id_idx on public.team_invitations (project_id);

-- The owner reads the new columns too; the code hash stays unreadable.
grant select (project_id, max_uses, uses) on public.team_invitations to authenticated;

-- Owner only. Returns the plain code once; only its hash is stored.
create function public.create_invite_link(p_project_id uuid, p_valid_hours integer default 72, p_max_uses integer default 1)
returns table (invitation_id uuid, code text, project_id uuid, expires_at timestamptz, max_uses integer)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_team uuid;
  v_raw text;
  v_code text;
  v_id uuid;
  v_expires timestamptz;
begin
  perform private.current_email();
  select p.team_id into v_team from public.shared_projects p where p.id = p_project_id;
  if v_team is null or not private.is_team_owner(v_team) then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;
  -- Serialize link creation per team so concurrent calls cannot pass the 20-link cap, and re-check the project's
  -- team binding, ownership and solo-project rule under the team row lock.
  perform 1 from public.teams t where t.id = v_team for update;
  if not found or not exists (select 1 from public.shared_projects p where p.id = p_project_id and p.team_id = v_team) or not private.is_team_owner(v_team) then
    raise exception 'project_not_found' using errcode = 'P0002';
  end if;
  if not private.project_alone_in_team(p_project_id) then
    raise exception 'project_team_has_other_projects' using errcode = '42501';
  end if;
  if p_valid_hours is null or p_valid_hours < 1 or p_valid_hours > 168 then
    raise exception 'invalid_validity' using errcode = '22023';
  end if;
  if p_max_uses is null or p_max_uses < 1 or p_max_uses > 10 then
    raise exception 'invalid_uses' using errcode = '22023';
  end if;
  if (select count(*) from public.team_invitations i
      where i.team_id = v_team and i.project_id is not null and i.revoked_at is null and i.redeemed_at is null and i.expires_at > now()) >= 20 then
    raise exception 'too_many_links' using errcode = '54000';
  end if;
  v_raw := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12) || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));
  v_code := substr(v_raw, 1, 6) || '-' || substr(v_raw, 7, 6) || '-' || substr(v_raw, 13, 6) || '-' || substr(v_raw, 19, 6);
  v_expires := now() + make_interval(hours => p_valid_hours);
  insert into public.team_invitations (team_id, project_id, email, code_hash, created_by, expires_at, max_uses)
  values (v_team, p_project_id, null, sha256(convert_to(v_raw, 'UTF8')), v_uid, v_expires, p_max_uses)
  returning id into v_id;
  return query select v_id, v_code, p_project_id, v_expires, p_max_uses;
end;
$$;

-- Same function as before, now also for links. The row lock makes simultaneous redemptions wait for each other, so a
-- link with one use left gives one membership. Any error rolls back the whole call.
create or replace function public.redeem_invitation(p_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_email text := private.current_email();
  v_code text := private.normalize_invite_code(p_code);
  v_inv public.team_invitations%rowtype;
begin
  if char_length(v_code) <> 24 then
    raise exception 'invite_not_found' using errcode = 'P0002';
  end if;
  select * into v_inv from public.team_invitations i
  where i.code_hash = sha256(convert_to(v_code, 'UTF8'))
  for update;
  if not found then
    raise exception 'invite_not_found' using errcode = 'P0002';
  end if;
  if v_inv.revoked_at is not null then
    raise exception 'invite_revoked' using errcode = 'P0001';
  end if;
  if v_inv.redeemed_at is not null then
    raise exception 'invite_used' using errcode = 'P0001';
  end if;
  if v_inv.expires_at <= now() then
    raise exception 'invite_expired' using errcode = 'P0001';
  end if;
  if v_inv.project_id is null and v_inv.email <> v_email then
    raise exception 'invite_wrong_email' using errcode = '42501';
  end if;
  if v_inv.project_id is not null and not private.project_alone_in_team(v_inv.project_id) then
    raise exception 'project_team_has_other_projects' using errcode = '42501';
  end if;
  if exists (select 1 from public.team_members m where m.team_id = v_inv.team_id and m.user_id = v_uid) then
    raise exception 'already_member' using errcode = '23505';
  end if;
  insert into public.team_members (team_id, user_id, role, email) values (v_inv.team_id, v_uid, 'member', v_email);
  update public.team_invitations i
  set uses = i.uses + 1,
      redeemed_at = case when i.uses + 1 >= i.max_uses then now() else null end,
      redeemed_by = v_uid
  where i.id = v_inv.id;
  return v_inv.team_id;
end;
$$;

revoke all on function public.create_invite_link(uuid, integer, integer) from public, anon;
grant execute on function public.create_invite_link(uuid, integer, integer) to authenticated;
