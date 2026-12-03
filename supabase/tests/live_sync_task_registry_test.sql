-- Database tests for Live Sync phase 3, the task register (migration …_live_sync_task_registry.sql). Run with
--   supabase start
--   supabase test db
-- The behaviour (two Managers, simultaneous reservations, expiry, resume, isolation) is tested against a real
-- PostgreSQL by supabase/tests/local/task-registry.local.mjs.
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

select has_table('public', 'task_registry', 'task_registry exists');
select has_function('public', 'register_planned_work', array['uuid', 'text', 'jsonb', 'integer'], 'register_planned_work exists');
select has_function('public', 'set_registry_status', array['uuid', 'text', 'text', 'text[]'], 'set_registry_status exists');
select has_function('public', 'resume_reservation', array['uuid', 'uuid', 'integer'], 'resume_reservation exists');
select has_trigger('public', 'task_registry', 'task_registry_no_viewers', 'viewers cannot register work');
select has_trigger('public', 'task_registry', 'task_registry_announce', 'register changes are announced to members');
select has_trigger('public', 'task_reservations', 'task_reservations_registry', 'reservations keep the register in step');
select ok(not has_function_privilege('anon', 'public.register_planned_work(uuid, text, jsonb, integer)', 'EXECUTE'), 'anonymous users cannot register work');
select ok(not has_function_privilege('anon', 'public.resume_reservation(uuid, uuid, integer)', 'EXECUTE'), 'anonymous users cannot resume reservations');
select ok(not has_table_privilege('authenticated', 'public.task_registry', 'INSERT') and not has_table_privilege('authenticated', 'public.task_registry', 'UPDATE') and not has_table_privilege('authenticated', 'public.task_registry', 'DELETE'), 'signed-in users write the register only through the functions');
select ok(has_table_privilege('authenticated', 'public.task_registry', 'SELECT'), 'members read the register (row-level security limits it to their projects)');
select ok(not has_column_privilege('authenticated', 'public.task_reservations', 'lease_token', 'SELECT'), 'lease tokens stay unreadable');

select * from finish();
rollback;
