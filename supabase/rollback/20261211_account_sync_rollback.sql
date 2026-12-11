-- Undo 20261211120000_account_sync.sql. Removes the synced copies of projects, chats and messages (the
-- devices keep their own); nothing else is touched. Run in one transaction, then delete the history row.
begin;
drop function if exists public.sync_push(jsonb, bigint);
drop function if exists public.sync_pull(bigint, text, integer);
drop function if exists private.sync_limit(text);
drop table if exists public.sync_items;
drop table if exists public.sync_state;
delete from supabase_migrations.schema_migrations where version = '20261211120000';
commit;
