-- Read-only fingerprint of Orqestra's schema (public + private). Run in the Supabase SQL editor of each
-- project; it only reads the catalog. Copy the whole result back. No data rows are read.
with objs as (
  select 'table' as kind, c.relname as name,
         md5(string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text, ',' order by a.attnum)) as hash
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
  where n.nspname = 'public' and c.relkind = 'r' group by c.relname
  union all
  select 'rls', c.relname, (c.relrowsecurity)::text
  from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'
  union all
  select 'constraint', conrelid::regclass::text || '.' || conname, md5(pg_get_constraintdef(oid))
  from pg_constraint where connamespace = 'public'::regnamespace
  union all
  select 'policy', tablename || '.' || policyname, md5(coalesce(qual,'') || '|' || coalesce(with_check,'') || '|' || cmd || '|' || array_to_string(roles, ','))
  from pg_policies where schemaname = 'public'
  union all
  select 'function', n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
         md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ','), ''))
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private') and p.prokind = 'f'
    and p.proname <> 'rls_auto_enable'
  union all
  select 'grant-fn', n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
         concat_ws(',', case when has_function_privilege('anon', p.oid, 'execute') then 'anon' end,
                        case when has_function_privilege('authenticated', p.oid, 'execute') then 'authenticated' end)
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private') and p.prokind = 'f' and p.proname <> 'rls_auto_enable'
  union all
  select 'grant-table', c.relname, concat_ws(',',
    case when has_table_privilege('anon', c.oid, 'select') then 'anon:s' end,
    case when has_table_privilege('authenticated', c.oid, 'select') then 'auth:s' end,
    case when has_table_privilege('authenticated', c.oid, 'insert') then 'auth:i' end,
    case when has_table_privilege('authenticated', c.oid, 'update') then 'auth:u' end,
    case when has_table_privilege('authenticated', c.oid, 'delete') then 'auth:d' end)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'
  union all
  select 'trigger', tgrelid::regclass::text || '.' || tgname, md5(pg_get_triggerdef(oid))
  from pg_trigger where not tgisinternal and tgrelid::regclass::text not like 'auth.%' and tgrelid::regclass::text not like 'storage.%'
)
select kind, name, hash from objs order by kind, name;
-- Migration history, if the project was migrated with the Supabase CLI or MCP:
-- select version, name from supabase_migrations.schema_migrations order by version;
