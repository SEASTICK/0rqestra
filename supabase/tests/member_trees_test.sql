-- Database tests for one agent tree per project member (migration …_member_trees.sql). Run with
--   supabase start
--   supabase test db
begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

select has_table('public', 'member_trees', 'member_trees exists');
select col_is_pk('public', 'member_trees', array['project_id', 'user_id'], 'one tree per project member');
select has_function('public', 'save_member_tree', array['uuid', 'jsonb', 'integer'], 'save_member_tree exists');
select has_trigger('public', 'member_trees', 'member_trees_owner_only', 'only the owner writes their tree');
select has_trigger('public', 'member_trees', 'member_trees_no_viewers', 'viewers cannot change trees');
select has_trigger('public', 'member_trees', 'member_trees_announce', 'changes are announced to members');
select ok(not has_function_privilege('anon', 'public.save_member_tree(uuid, jsonb, integer)', 'EXECUTE'), 'anonymous users cannot save trees');
select ok(not has_table_privilege('authenticated', 'public.member_trees', 'INSERT') and not has_table_privilege('authenticated', 'public.member_trees', 'UPDATE'), 'signed-in users write only through save_member_tree');
select ok(has_table_privilege('authenticated', 'public.project_trees', 'SELECT'), 'the earlier shared tree stays readable');
select throws_ok($$ select * from public.save_project_tree(gen_random_uuid(), '{"nodes":[],"edges":[]}'::jsonb, 0) $$, '42501', 'project_tree_read_only', 'the earlier shared tree is read-only');

select * from finish();
rollback;
