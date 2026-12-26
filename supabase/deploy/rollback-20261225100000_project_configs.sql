-- Takes back 20261225100000_project_configs. The types and platforms saved with shared projects are lost; each computer keeps its own.
begin;
drop table if exists public.project_configs;
commit;
