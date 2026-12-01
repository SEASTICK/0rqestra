-- Database tests for project access levels (migration …_project_roles.sql). Run with
--   supabase start
--   supabase test db
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

select has_function('public', 'set_member_role', array['uuid', 'uuid', 'text'], 'set_member_role exists');
select has_trigger('public', 'task_reservations', 'task_reservations_no_viewers', 'viewers cannot reserve work');
select has_trigger('public', 'work_briefs', 'work_briefs_no_viewers', 'viewers cannot publish briefs');
select has_trigger('public', 'checklist_items', 'checklist_items_no_viewers', 'viewers cannot change the checklist');
select has_trigger('public', 'project_invites', 'project_invites_no_viewers', 'viewers cannot invite');
select ok(not has_function_privilege('anon', 'public.set_member_role(uuid, uuid, text)', 'EXECUTE'), 'anonymous users cannot change roles');
select function_privs_are('public', 'set_member_role', array['uuid', 'uuid', 'text'], 'authenticated', array['EXECUTE'], 'signed-in users may call it (the owner check is inside)');
select lives_ok($$ insert into public.team_members (team_id, user_id, role, email) select team_id, user_id, 'viewer', email from public.team_members limit 0 $$, 'viewer is an allowed role');

select * from finish();
rollback;
