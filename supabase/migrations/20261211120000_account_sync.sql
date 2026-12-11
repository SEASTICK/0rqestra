-- Account sync: the same projects, conversations and messages on every device of one account (the desktop app
-- and the web app).
--
-- What is stored: each person's own projects (their settings, team and project memory), their conversations
-- and the messages in them. One row per item, so two devices that add messages at the same time never
-- overwrite each other, and a message sent twice (a retry) is stored once.
--
-- Who can read it: only the account itself. Nothing here is visible to the members of a shared project; the
-- shared parts of a shared project stay in the tables made for them (team_messages, member_trees, ...), with
-- their roles and rules. The tables are reached only through sync_push and sync_pull, which always act on the
-- caller's own rows.
--
-- How changes travel: every push takes the account's lock (one row in sync_state), raises its revision and
-- stamps the changed rows with it. A device pulls the rows above the revision it has seen. Because pushes of one
-- account are serialized by that lock, a row with a lower revision is never committed after a pull has passed it.
--
-- Deletions are kept as tombstones, so a device that was offline learns about them, and a stale device can never
-- bring a deleted item back. Deleting a project deletes its conversations and messages; deleting a
-- conversation deletes its messages. The rows inside are removed; the one tombstone above them is enough.
--
-- Conflicts. Each change says which revision of the item the device last saw (`base`). A change made on top of
-- the current revision always applies, whatever the device's clock says. Only when two devices changed the same
-- item concurrently does the later device time (`at`) win, and a time more than a minute ahead of the server
-- counts as the server's time, so a device with a clock in the future cannot win every conflict. Messages are
-- separate items, so this never loses a message.
--
-- Deleting from a device that was offline: a deletion is refused when the item, or anything inside it, changed
-- after what the device has seen (`p_seen`). The item and everything inside it are then sent to the devices
-- again, so the device that deleted it gets the newer content back instead of losing it.
--
-- Limits: every row counts, tombstones too. Tombstones older than 90 days are removed; a device that has not
-- synced since before then is told to start over (`reset`) and sends what it has again.
--
-- Safe to run again: every object is created only if it is missing, or replaced with the same definition.

create table if not exists public.sync_state (
  user_id uuid primary key references auth.users (id) on delete cascade,
  rev bigint not null default 0 check (rev >= 0),
  items integer not null default 0 check (items >= 0),
  bytes bigint not null default 0 check (bytes >= 0),
  -- Tombstones up to this revision have been removed (see sync_pull's reset).
  floor_rev bigint not null default 0 check (floor_rev >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.sync_items (
  user_id uuid not null references auth.users (id) on delete cascade,
  -- project: "<project>", chat: "<project>/<chat>", message: "<project>/<chat>/<message>"
  id text not null,
  kind text not null check (kind in ('project', 'chat', 'message')),
  body jsonb,
  deleted boolean not null default false,
  at bigint not null check (at >= 0),
  rev bigint not null check (rev >= 1),
  size integer not null default 0 check (size >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, id),
  check ((deleted and body is null) or (not deleted and body is not null and jsonb_typeof(body) = 'object'))
);
create index if not exists sync_items_rev_idx on public.sync_items (user_id, rev, id);

alter table public.sync_state enable row level security;
alter table public.sync_items enable row level security;
revoke all on public.sync_state, public.sync_items from public, anon, authenticated;

-- Limits per account and per call. A message holds text, not files (attachments stay on the device for now).
create or replace function private.sync_limit(p_name text) returns bigint
language sql immutable set search_path = '' as $$
  select case p_name
    when 'changes' then 500
    when 'project_bytes' then 1048576
    when 'chat_bytes' then 16384
    when 'message_bytes' then 524288
    when 'items' then 200000
    when 'bytes' then 524288000
    when 'pull' then 1000
    when 'tombstone_days' then 90
    when 'clock_skew_ms' then 60000
  end
$$;

-- Applies the caller's changes. p_changes is an array of
--   {"id": "<project>[/<chat>[/<message>]]", "kind": "project"|"chat"|"message", "at": <ms>, "base": <rev>, "body": {...}}
--   {"id": "...", "kind": "...", "at": <ms>, "base": <rev>, "deleted": true}
-- `base` is the revision of the item the device last saw (0 or missing: none). p_seen is the highest revision the
-- device has pulled. Returns {"rev": <the account's revision now>, "applied": <n>, "ignored": [ids not applied]};
-- every applied change has revision `rev`. Refuses the whole call when a change is malformed or a limit is passed.
create or replace function public.sync_push(p_changes jsonb, p_seen bigint default 0) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  st public.sync_state;
  c jsonb;
  v_id text;
  v_kind text;
  v_at bigint;
  v_base bigint;
  v_deleted boolean;
  v_body jsonb;
  v_size integer;
  v_parts integer;
  cur public.sync_items;
  v_found boolean;
  gone_items integer;
  gone_bytes bigint;
  purged_rev bigint;
  now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_seen bigint := greatest(coalesce(p_seen, 0), 0);
  changed boolean := false;
  applied integer := 0;
  ignored text[] := '{}';
begin
  if me is null then raise exception 'not_signed_in' using errcode = '42501'; end if;
  if p_changes is null or jsonb_typeof(p_changes) <> 'array' then raise exception 'bad_changes' using errcode = '22023'; end if;
  if jsonb_array_length(p_changes) > private.sync_limit('changes') then raise exception 'too_many_changes' using errcode = '22023'; end if;

  insert into public.sync_state (user_id) values (me) on conflict (user_id) do nothing;
  select * into st from public.sync_state where user_id = me for update;
  st.rev := st.rev + 1;

  -- Old tombstones go, a few at a time.
  with old as (
    delete from public.sync_items
    where (user_id, id) in (
      select user_id, id from public.sync_items
      where user_id = me and deleted and updated_at < now() - make_interval(days => private.sync_limit('tombstone_days')::integer)
      limit 500
    )
    returning rev
  )
  select count(*), max(rev) into gone_items, purged_rev from old;
  if gone_items > 0 then
    st.items := st.items - gone_items;
    st.floor_rev := greatest(st.floor_rev, purged_rev);
  end if;

  for c in select value from jsonb_array_elements(p_changes) loop
    if jsonb_typeof(c) <> 'object' then raise exception 'bad_change' using errcode = '22023'; end if;
    v_id := c ->> 'id';
    v_kind := c ->> 'kind';
    v_deleted := coalesce((c ->> 'deleted')::boolean, false);
    v_body := case when v_deleted then null else c -> 'body' end;
    begin
      v_at := (c ->> 'at')::bigint;
      v_base := coalesce((c ->> 'base')::bigint, 0);
    exception when others then
      raise exception 'bad_time' using errcode = '22023';
    end;
    if v_id is null or v_id !~ '^[A-Za-z0-9_.:-]{1,100}(/[A-Za-z0-9_.:-]{1,100}){0,2}$' or v_id ~ '(^|/)\.+(/|$)' then
      raise exception 'bad_id' using errcode = '22023';
    end if;
    v_parts := array_length(string_to_array(v_id, '/'), 1);
    if v_kind is null or v_kind <> (array['project', 'chat', 'message'])[v_parts] then
      raise exception 'bad_kind' using errcode = '22023';
    end if;
    if v_at is null or v_at < 0 or v_base < 0 then raise exception 'bad_time' using errcode = '22023'; end if;
    -- A clock ahead of the server's counts as the server's time.
    v_at := least(v_at, now_ms + private.sync_limit('clock_skew_ms'));
    if not v_deleted and (v_body is null or jsonb_typeof(v_body) <> 'object') then
      raise exception 'bad_body' using errcode = '22023';
    end if;
    v_size := coalesce(octet_length(v_body::text), 0);
    if v_size > private.sync_limit(v_kind || '_bytes') then raise exception 'item_too_large' using errcode = '22023'; end if;

    select * into cur from public.sync_items where user_id = me and id = v_id for update;
    v_found := found;

    -- A deleted item stays deleted; so do the items inside a deleted project or conversation (deleting one of
    -- those again changes nothing).
    if (v_found and cur.deleted)
      or exists (
        select 1 from public.sync_items p
        where p.user_id = me and p.deleted
          and p.id in (split_part(v_id, '/', 1), split_part(v_id, '/', 1) || '/' || split_part(v_id, '/', 2))
          and p.id <> v_id
      ) then
      ignored := ignored || v_id;
      continue;
    end if;

    if v_deleted then
      -- Refused when the device has not seen the latest of the item or of something inside it. Everything
      -- there is sent again, so the device gets it back.
      if (v_found and v_base <> cur.rev) or exists (
        select 1 from public.sync_items where user_id = me and starts_with(id, v_id || '/') and rev > v_seen
      ) then
        update public.sync_items set rev = st.rev, updated_at = now()
        where user_id = me and not deleted and (id = v_id or starts_with(id, v_id || '/'));
        changed := true;
        ignored := ignored || v_id;
        continue;
      end if;
      -- Everything inside goes; the item itself becomes a tombstone. An item this account never pushed gets a
      -- tombstone too, so a device that still has it cannot push it later.
      with gone as (
        delete from public.sync_items where user_id = me and starts_with(id, v_id || '/') returning size
      )
      select count(*), coalesce(sum(size), 0) into gone_items, gone_bytes from gone;
      st.items := st.items - gone_items;
      st.bytes := st.bytes - gone_bytes;
      if v_found then
        update public.sync_items
        set deleted = true, body = null, size = 0, at = greatest(at, v_at), rev = st.rev, updated_at = now()
        where user_id = me and id = v_id;
        st.bytes := st.bytes - cur.size;
      else
        if st.items + 1 > private.sync_limit('items') then raise exception 'sync_quota_items' using errcode = '53400'; end if;
        insert into public.sync_items (user_id, id, kind, body, deleted, at, rev, size)
        values (me, v_id, v_kind, null, true, v_at, st.rev, 0);
        st.items := st.items + 1;
      end if;
      changed := true;
      applied := applied + 1;
      continue;
    end if;

    if v_found then
      -- On top of what is stored: applies. Concurrent with another device's change: the later time wins.
      if v_base <> cur.rev and v_at <= cur.at then
        ignored := ignored || v_id;
        continue;
      end if;
      update public.sync_items
      set body = v_body, size = v_size, at = greatest(v_at, cur.at), rev = st.rev, updated_at = now()
      where user_id = me and id = v_id;
      st.bytes := st.bytes - cur.size + v_size;
    else
      if st.items + 1 > private.sync_limit('items') then raise exception 'sync_quota_items' using errcode = '53400'; end if;
      insert into public.sync_items (user_id, id, kind, body, deleted, at, rev, size)
      values (me, v_id, v_kind, v_body, false, v_at, st.rev, v_size);
      st.items := st.items + 1;
      st.bytes := st.bytes + v_size;
    end if;
    changed := true;
    applied := applied + 1;
  end loop;

  if st.bytes > private.sync_limit('bytes') then raise exception 'sync_quota_bytes' using errcode = '53400'; end if;

  if not changed then
    -- Nothing changed: the revision is not raised, so other devices have nothing new to pull.
    st.rev := st.rev - 1;
  end if;
  update public.sync_state set rev = st.rev, items = st.items, bytes = st.bytes, floor_rev = st.floor_rev, updated_at = now() where user_id = me;
  return jsonb_build_object('rev', st.rev, 'applied', applied, 'ignored', to_jsonb(ignored));
end;
$$;

-- The caller's items changed after a point: revision p_since, and within that revision after id p_after (''
-- for all of it). Returns {"rev": <the account's revision now>, "items": [{id, kind, body, deleted, at, rev}],
-- "more": <true when another page follows>, "next": {"since": <rev>, "after": <id>}}, or {"reset": true} when
-- tombstones the device has not seen were removed since: the device then starts over from 0. Projects come before
-- their conversations and conversations before their messages within a revision, as ids sort that way.
create or replace function public.sync_pull(p_since bigint, p_after text default '', p_limit integer default 1000) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  lim integer := least(greatest(coalesce(p_limit, 1000), 1), private.sync_limit('pull')::integer);
  page jsonb;
  n integer;
  last_rev bigint;
  last_id text;
  now_rev bigint;
  floor bigint;
begin
  if me is null then raise exception 'not_signed_in' using errcode = '42501'; end if;
  if p_since is null or p_since < 0 then raise exception 'bad_since' using errcode = '22023'; end if;
  select coalesce(max(rev), 0), coalesce(max(floor_rev), 0) into now_rev, floor from public.sync_state where user_id = me;
  if p_since > 0 and p_since < floor then
    return jsonb_build_object('rev', now_rev, 'reset', true, 'items', '[]'::jsonb, 'more', false, 'next', jsonb_build_object('since', 0, 'after', ''));
  end if;
  with rows as (
    select id, kind, body, deleted, at, rev
    from public.sync_items
    where user_id = me and (rev > p_since or (rev = p_since and id > coalesce(p_after, '')))
      and rev <= now_rev
    order by rev, id
    limit lim + 1
  )
  select coalesce(jsonb_agg(to_jsonb(rows) order by rev, id), '[]'::jsonb) into page from rows;
  n := jsonb_array_length(page);
  if n > lim then
    page := page - lim;
    n := lim;
  end if;
  if n > 0 then
    last_rev := (page -> (n - 1) ->> 'rev')::bigint;
    last_id := page -> (n - 1) ->> 'id';
  else
    last_rev := greatest(p_since, 0);
    last_id := coalesce(p_after, '');
  end if;
  return jsonb_build_object(
    'rev', now_rev,
    'items', page,
    'more', n = lim and exists (
      select 1 from public.sync_items
      where user_id = me and rev <= now_rev and (rev > last_rev or (rev = last_rev and id > last_id))
    ),
    'next', jsonb_build_object('since', last_rev, 'after', last_id)
  );
end;
$$;

revoke all on function public.sync_push(jsonb, bigint), public.sync_pull(bigint, text, integer) from public, anon;
grant execute on function public.sync_push(jsonb, bigint), public.sync_pull(bigint, text, integer) to authenticated;
revoke all on function private.sync_limit(text) from public, anon, authenticated;
