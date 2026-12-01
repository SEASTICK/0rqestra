-- 0rqestra friends: an opt-in "last active" time, and short notes between members of a shared project.
--
-- Last active (opt-in, coarse):
-- * A person chooses to share when they were last active. Only then is a time kept, and only rounded
--   down to 5 minutes; the precise presence heartbeat is never stored. Turning it off clears it.
-- * list_friends returns that time only for accepted friends who share it.
--
-- Project notes:
-- * A short note (1-280 characters) from one member of a shared project to another, about that
--   project. Both must be members when it is sent; the acting user is auth.uid().
-- * Only the two people in a note can read it, and only while both are still members of the project.
-- * Only send_project_note writes a note; only the recipient marks it read. New notes are announced
--   on the recipient's and sender's private friends:<user> topic (content-free).

-- ---------------------------------------------------------------------------------------------
-- Last active
-- ---------------------------------------------------------------------------------------------

alter table public.profiles
  add column share_last_active boolean not null default false,
  add column last_active_at timestamptz;

create function public.set_share_last_active(p_on boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_username();
  update public.profiles p set share_last_active = coalesce(p_on, false),
    last_active_at = case when coalesce(p_on, false) then p.last_active_at else null end,
    updated_at = now()
    where p.user_id = auth.uid();
  return coalesce(p_on, false);
end;
$$;

-- Records "active now", rounded down to 5 minutes, and only for someone who shares it. Calls more
-- often than every few minutes change nothing.
create function public.touch_last_active() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    return;
  end if;
  update public.profiles p set last_active_at = date_bin('5 minutes', now(), timestamptz '2000-01-01')
    where p.user_id = auth.uid() and p.share_last_active
      and (p.last_active_at is null or p.last_active_at < date_bin('5 minutes', now(), timestamptz '2000-01-01'));
end;
$$;

create function private.shared_last_active_of(p_user uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select case when pr.share_last_active then pr.last_active_at end from public.profiles pr where pr.user_id = p_user;
$$;

drop function public.list_friends();
create function public.list_friends()
returns table (request_id uuid, user_id uuid, username text, display_name text, state text, created_at timestamptz, last_active timestamptz)
language sql stable security definer set search_path = '' as $$
  select f.id,
         o.other,
         coalesce(private.username_of(o.other), 'unknown'),
         private.display_name_of(o.other),
         case when f.status = 'accepted' then 'friend' when f.requester_id = auth.uid() then 'outgoing' else 'incoming' end,
         f.created_at,
         case when f.status = 'accepted' then private.shared_last_active_of(o.other) end
  from public.friendships f
  cross join lateral (select case when f.requester_id = auth.uid() then f.addressee_id else f.requester_id end as other) o
  where auth.uid() in (f.requester_id, f.addressee_id)
  order by f.created_at desc
  limit 500;
$$;

-- ---------------------------------------------------------------------------------------------
-- Project notes
-- ---------------------------------------------------------------------------------------------

create table public.project_notes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.shared_projects (id) on delete cascade,
  sender_id uuid not null references auth.users (id) on delete cascade,
  recipient_id uuid not null references auth.users (id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 280),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  check (sender_id <> recipient_id)
);
create index project_notes_recipient_idx on public.project_notes (recipient_id, created_at desc);
create index project_notes_sender_idx on public.project_notes (sender_id);
create index project_notes_project_idx on public.project_notes (project_id);
alter table public.project_notes enable row level security;
revoke all on public.project_notes from anon, authenticated;
grant select on public.project_notes to authenticated;

-- Both people are members of the project's team now. It answers only for the caller and one other
-- person, so it cannot be used to look up who else is in a project.
create function private.both_project_members(p_project uuid, a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select (select auth.uid()) in (a, b)
    and (select count(distinct m.user_id) from public.shared_projects p join public.team_members m on m.team_id = p.team_id
         where p.id = p_project and m.user_id in (a, b)) = 2;
$$;

create policy "Note participants read their notes while both are members" on public.project_notes
  for select to authenticated
  using ((select auth.uid()) in (sender_id, recipient_id) and private.both_project_members(project_id, sender_id, recipient_id));

create function public.send_project_note(p_project_id uuid, p_recipient uuid, p_body text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_body text := btrim(coalesce(p_body, ''));
  v_id uuid;
begin
  perform private.require_username();
  if p_recipient is null or p_recipient = v_uid then
    raise exception 'invalid_note_recipient' using errcode = '22023';
  end if;
  if char_length(v_body) < 1 or char_length(v_body) > 280 then
    raise exception 'invalid_note' using errcode = '22023';
  end if;
  if not private.both_project_members(p_project_id, v_uid, p_recipient) then
    raise exception 'not_project_members' using errcode = '42501';
  end if;
  if (select count(*) from public.project_notes n where n.sender_id = v_uid and n.created_at > now() - interval '1 hour') >= 30 then
    raise exception 'too_many_notes' using errcode = '54000';
  end if;
  insert into public.project_notes (project_id, sender_id, recipient_id, body) values (p_project_id, v_uid, p_recipient, v_body) returning id into v_id;
  return v_id;
end;
$$;

-- The recipient marks notes read (others are ignored).
create function public.mark_project_notes_read(p_ids uuid[]) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
begin
  if auth.uid() is null then
    raise exception 'not_signed_in' using errcode = '28000';
  end if;
  update public.project_notes x set read_at = now()
    where x.id = any(coalesce(p_ids, '{}')) and x.recipient_id = auth.uid() and x.read_at is null;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Announced to both people (friends:<user>), like friend requests and invitations.
create or replace function private.announce_friends_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_people uuid[];
  v_user uuid;
begin
  if tg_table_name = 'friendships' then
    v_people := array[coalesce(new.requester_id, old.requester_id), coalesce(new.addressee_id, old.addressee_id)];
  elsif tg_table_name = 'project_notes' then
    v_people := array[coalesce(new.recipient_id, old.recipient_id), coalesce(new.sender_id, old.sender_id)];
  else
    v_people := array[coalesce(new.invitee_id, old.invitee_id), coalesce(new.invited_by, old.invited_by)];
  end if;
  foreach v_user in array v_people loop
    perform realtime.send('{}'::jsonb, 'friends_changed', 'friends:' || v_user::text, true);
  end loop;
  return null;
end;
$$;
create trigger project_notes_announce after insert or update on public.project_notes
  for each row execute function private.announce_friends_change();

revoke all on function private.shared_last_active_of(uuid) from public, anon, authenticated;
-- The read policy calls it as the reader.
revoke all on function private.both_project_members(uuid, uuid, uuid) from public, anon;
grant execute on function private.both_project_members(uuid, uuid, uuid) to authenticated;
revoke all on function public.set_share_last_active(boolean), public.touch_last_active(), public.list_friends(),
  public.send_project_note(uuid, uuid, text), public.mark_project_notes_read(uuid[]) from public, anon;
grant execute on function public.set_share_last_active(boolean), public.touch_last_active(), public.list_friends(),
  public.send_project_note(uuid, uuid, text), public.mark_project_notes_read(uuid[]) to authenticated;
