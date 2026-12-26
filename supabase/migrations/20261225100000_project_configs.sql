-- What a shared project is (its type, platforms and needs: packages/contracts/src/project-config.ts), so that everyone in it
-- gets the same answer. Members read it; members who may change the project write it. No addresses, keys or limits.
-- Take it back: supabase/deploy/rollback-20261225100000_project_configs.sql. An app without this table goes on as before.
begin;

create table public.project_configs (
  project_id uuid primary key references public.shared_projects (id) on delete cascade,
  config jsonb not null check (jsonb_typeof(config) = 'object' and pg_column_size(config) <= 4000),
  updated_at timestamptz not null default now()
);

alter table public.project_configs enable row level security;
revoke all on public.project_configs from anon, authenticated;
grant select, insert, update on public.project_configs to authenticated;

create policy project_configs_read on public.project_configs for select to authenticated
  using (private.is_project_member(project_id));
create policy project_configs_add on public.project_configs for insert to authenticated
  with check (private.is_project_member(project_id));
create policy project_configs_change on public.project_configs for update to authenticated
  using (private.is_project_member(project_id)) with check (private.is_project_member(project_id));

-- A viewer reads and never writes, as for the other things a project shares.
create trigger project_configs_no_viewers before insert or update on public.project_configs
  for each row execute function private.deny_viewer_writes();

commit;
