-- Takes back 20261224120000_hosting_auto_deploy.sql: nothing is deployed by itself any more. Deploys already queued stay queued.
begin;
drop function if exists public.hosting_auto_deploy(text, integer);
alter table private.hosting_settings drop column if exists auto_deploy;
commit;
