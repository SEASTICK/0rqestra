-- Profile pictures that friends and teammates can see. A picture is a small JPEG (128 px, about
-- 10 KB) kept as a data URL on the profile. It is readable only by its owner, the owner's friends
-- and people in a team with the owner, through get_avatars; the profiles table itself stays
-- readable by the owner only. Safe to run more than once.
alter table public.profiles add column if not exists avatar text;
alter table public.profiles drop constraint if exists profiles_avatar_valid;
alter table public.profiles add constraint profiles_avatar_valid
  check (avatar is null or (char_length(avatar) <= 60000 and avatar ~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$'));

create or replace function public.set_my_avatar(p_avatar text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  update public.profiles set avatar = nullif(btrim(coalesce(p_avatar, '')), ''), updated_at = now() where user_id = auth.uid();
end;
$$;
revoke all on function public.set_my_avatar(text) from public, anon;
grant execute on function public.set_my_avatar(text) to authenticated;

create or replace function public.get_avatars(p_user_ids uuid[]) returns table (user_id uuid, avatar text)
language sql stable security definer set search_path = '' as $$
  select p.user_id, p.avatar
  from public.profiles p
  where auth.uid() is not null
    and p.avatar is not null
    and cardinality(coalesce(p_user_ids, '{}')) <= 100
    and p.user_id = any (coalesce(p_user_ids, '{}'))
    and (
      p.user_id = auth.uid()
      or private.are_friends(auth.uid(), p.user_id)
      or exists (
        select 1 from public.team_members a join public.team_members b on b.team_id = a.team_id
        where a.user_id = auth.uid() and b.user_id = p.user_id
      )
    );
$$;
revoke all on function public.get_avatars(uuid[]) from public, anon;
grant execute on function public.get_avatars(uuid[]) to authenticated;
