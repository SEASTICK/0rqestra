-- Rollback of 20261219120000_invite_links.sql: invitations are tied to an email address again, and links are gone.
-- Link rows (and the memberships they gave) are not touched except the links themselves, which are deleted. Run it only
-- with Philip's approval, in the project the migration was applied to.

drop function if exists public.create_invite_link(uuid, integer, integer);

-- The function as it was in 20261118174731_teams_phase1.sql.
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
  if v_inv.email <> v_email then
    raise exception 'invite_wrong_email' using errcode = '42501';
  end if;
  if exists (select 1 from public.team_members m where m.team_id = v_inv.team_id and m.user_id = v_uid) then
    raise exception 'already_member' using errcode = '23505';
  end if;
  insert into public.team_members (team_id, user_id, role, email) values (v_inv.team_id, v_uid, 'member', v_email);
  update public.team_invitations i set redeemed_at = now(), redeemed_by = v_uid where i.id = v_inv.id;
  return v_inv.team_id;
end;
$$;

delete from public.team_invitations where project_id is not null;
drop index if exists public.team_invitations_project_id_idx;
alter table public.team_invitations
  drop constraint if exists team_invitations_uses_within_max,
  drop constraint if exists team_invitations_email_or_link,
  drop column if exists uses,
  drop column if exists max_uses,
  drop column if exists project_id,
  alter column email set not null;
