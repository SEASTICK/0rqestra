-- public.rls_auto_enable() is the function of the event trigger ensure_rls (it turns on row-level security
-- for every new table in public; created in the Supabase dashboard, not by a migration here). It is never
-- meant to be called through the Data API (the security advisor flagged that anon and authenticated could).
-- Event triggers do not check EXECUTE, so the trigger keeps working without these grants.
-- Guarded, because the function exists only where the dashboard created it (not in local test databases).
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'rls_auto_enable') then
    revoke all on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end;
$$;
