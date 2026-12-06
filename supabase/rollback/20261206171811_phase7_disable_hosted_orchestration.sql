-- Operational rollback. Keep the tree privacy triggers, tree archive and newly shared rows.
-- Execute separately only when the owner authorizes disabling Phase 7.
begin;
set local lock_timeout = '5s';
revoke execute on function public.shared_orchestration_view(uuid),
  public.write_shared_orchestration(uuid,text,integer,jsonb,text[])
  from public, anon, authenticated, service_role;
notify pgrst, 'reload schema';
commit;
