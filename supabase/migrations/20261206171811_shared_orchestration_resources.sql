-- Versioned orchestration resources use the existing shared decision history and notification trigger.
alter table public.shared_decisions add column resource jsonb;
alter table public.shared_decisions add constraint shared_orchestration_namespace
  check ((key like 'vf7.%') = (resource is not null));

-- TRUNCATE bypasses row-level security. Shared rows are managed through the existing RPCs.
revoke truncate on table public.shared_decisions, public.shared_tasks from public, anon, authenticated;

create function public.shared_orchestration_view(p_project_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.is_project_member(p_project_id) then
    raise exception 'not_project_member' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('key', r.key, 'version', r.version, 'status', r.status,
      'owner', r.approved_by, 'updatedAt', r.updated_at, 'tasks', r.task_keys,
      'document', case when r.status = 'active' then r.resource else null end))
    from (
      select * from (
        select distinct on (d.key) d.* from public.shared_decisions d
        where d.project_id = p_project_id and d.key like 'vf7.%'
        order by d.key, d.version desc
      ) latest
      order by (key = 'vf7.playbook') desc, updated_at desc, key
      limit 200
    ) r
  ), '[]'::jsonb);
end;
$$;

create function public.write_shared_orchestration(p_project_id uuid, p_key text, p_base integer,
  p_document jsonb, p_tasks text[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := private.require_project_editor(p_project_id);
  owner boolean := private.project_role(p_project_id) = 'owner';
  previous public.shared_decisions%rowtype;
  kind text := p_document->>'kind';
  allowed text[];
  next_version integer;
  tasks text[] := coalesce(p_tasks, '{}');
begin
  if p_key is null or p_key !~ '^vf7\.(playbook|((proposal|decision|memory|handoff|assessment)\.[0-9a-f]{24,32}))$' then
    raise exception 'invalid_resource_key' using errcode = '22023';
  end if;
  if p_key = 'vf7.playbook' and not owner then
    raise exception 'playbook_owner_required' using errcode = '42501';
  end if;
  perform 1 from public.shared_projects where id = p_project_id for update;
  select * into previous from public.shared_decisions
    where project_id = p_project_id and key = p_key order by version desc limit 1 for update;
  if previous.approved_by is not null and previous.approved_by <> actor and not owner then
    raise exception 'resource_owner_required' using errcode = '42501';
  end if;
  if p_base is distinct from previous.version then
    return jsonb_build_object('status', 'conflict', 'version', previous.version);
  end if;
  if p_document is null or p_document = 'null'::jsonb then
    if previous.status is distinct from 'active' then return jsonb_build_object('status', 'conflict', 'version', previous.version); end if;
    update public.shared_decisions set status = 'revoked', revoked_by = actor where id = previous.id;
    return jsonb_build_object('status', 'revoked', 'version', previous.version);
  end if;

  if jsonb_typeof(p_document) <> 'object' or octet_length(p_document::text) > 8000
      or kind is distinct from split_part(p_key, '.', 2)
      or cardinality(tasks) > 12
      or exists (select 1 from unnest(tasks) t where t is null or not private.is_task_key(t) or
        not exists (select 1 from public.shared_tasks where project_id = p_project_id and key = t)) then
    raise exception 'invalid_orchestration_document' using errcode = '22023';
  end if;
  allowed := case kind
    when 'playbook' then array['kind', 'rules']
    when 'proposal' then array['kind', 'rules', 'base']
    when 'decision' then array['kind', 'title', 'summary', 'category', 'sources']
    else array['kind', 'title', 'category', 'sources', 'sourceTask', 'assessment', 'decisions'] end;
  if exists (select 1 from jsonb_object_keys(p_document) k where not k = any(allowed)) then
    raise exception 'unknown_resource_fields' using errcode = '22023';
  end if;

  if kind in ('playbook', 'proposal') then
    if cardinality(tasks) <> 0 or jsonb_typeof(p_document->'rules') is distinct from 'array' or
      jsonb_array_length(p_document->'rules') > 12 or exists (
        select 1 from jsonb_array_elements(p_document->'rules') rule
        where jsonb_typeof(rule) <> 'object'
          or rule - array['role','capabilities','permissions','review','instructions'] <> '{}'::jsonb
          or coalesce(rule->>'role','') !~ '^(\*|[A-Za-z][A-Za-z ]{0,39})$'
          or lower(rule->>'role') = 'manager'
          or (rule ? 'capabilities' and not rule->'capabilities' <@ '["code","research","review","security-review","test","database","debug"]'::jsonb)
          or (rule ? 'permissions' and not rule->'permissions' <@ '["read","write","report","run"]'::jsonb)
          or (rule ? 'review' and not rule->'review' <@ '["review","security-review"]'::jsonb)
          or (rule ? 'instructions' and (jsonb_typeof(rule->'instructions') <> 'string' or length(rule->>'instructions') > 180))
      ) or (kind = 'proposal' and coalesce(p_document->>'base','') !~ '^(|[1-9][0-9]{0,8})$') then
      raise exception 'invalid_playbook' using errcode = '22023';
    end if;
  else
    if jsonb_typeof(p_document->'title') is distinct from 'string' or
       length(p_document->>'title') not between 1 and 160 or
       coalesce(p_document->>'category','') !~ '^(solution|decision|api|database|finding|convention|limitation|bug|pattern)$' or
       jsonb_typeof(p_document->'sources') is distinct from 'array' or
       jsonb_array_length(p_document->'sources') > 16 or exists (
         select 1 from jsonb_array_elements(p_document->'sources') s
         where jsonb_typeof(s) <> 'object' or s - array['path','version'] <> '{}'::jsonb
           or not coalesce(private.is_syncable_path(s->>'path'), false)
           or coalesce(s->>'version','') !~ '^[a-f0-9]{64}$'
       ) then raise exception 'invalid_source_references' using errcode = '22023'; end if;
    if kind = 'decision' and (jsonb_typeof(p_document->'summary') is distinct from 'string' or
       length(p_document->>'summary') not between 1 and 400) then
      raise exception 'invalid_decision' using errcode = '22023';
    end if;
    if kind <> 'decision' then
      if jsonb_array_length(p_document->'sources') = 0 or
         not exists (select 1 from public.shared_tasks t where t.project_id = p_project_id
           and t.key = p_document->>'sourceTask' and t.claimed_by = actor and t.status = 'done' and t.verification = 'passed') then
        raise exception 'verified_task_required' using errcode = '42501';
      end if;
      if kind = 'handoff' and (cardinality(tasks) = 0 or exists (
        select 1 from public.shared_tasks where project_id = p_project_id and key = any(tasks)
          and not ((p_document->>'sourceTask') = any(depends_on))
      )) then raise exception 'handoff_dependency_required' using errcode = '22023'; end if;
      if jsonb_typeof(p_document->'assessment') is distinct from 'object' or
        (p_document->'assessment') - array['template','version','criteria'] <> '{}'::jsonb or
        coalesce(p_document#>>'{assessment,template}','') !~ '^(developer|reviewer|database|ui|researcher|custom)$' or
        coalesce(p_document#>>'{assessment,version}','') !~ '^[1-9][0-9]{0,5}$' or
        jsonb_typeof(p_document#>'{assessment,criteria}') is distinct from 'array' or
        jsonb_array_length(p_document#>'{assessment,criteria}') > 2 or exists (
          select 1 from jsonb_array_elements(p_document#>'{assessment,criteria}') criterion
          where jsonb_typeof(criterion) <> 'string' or length(criterion#>>'{}') > 120
        ) then raise exception 'invalid_assessment' using errcode = '22023'; end if;
      if jsonb_typeof(p_document->'decisions') is distinct from 'object' or exists (
        select 1 from jsonb_each_text(p_document->'decisions') d
        where d.key !~ '^vf7\.decision\.[a-f0-9]{24,32}$' or d.value !~ '^[1-9][0-9]{0,8}$'
          or not exists (select 1 from public.shared_decisions s where s.project_id = p_project_id
            and s.key = d.key and s.version::text = d.value and s.status = 'active')
      ) then raise exception 'outdated_decisions' using errcode = '22023'; end if;
    end if;
  end if;

  next_version := coalesce(previous.version, 0) + 1;
  update public.shared_decisions set status = 'superseded' where id = previous.id and status = 'active';
  insert into public.shared_decisions (project_id, key, version, topic, answer, task_keys, approved_by, resource)
    values (p_project_id, p_key, next_version, 'Orchestration resource', kind, tasks, actor, p_document);
  return jsonb_build_object('status','recorded','version',next_version);
end;
$$;

revoke all on function public.shared_orchestration_view(uuid),
  public.write_shared_orchestration(uuid,text,integer,jsonb,text[]) from public, anon;
grant execute on function public.shared_orchestration_view(uuid),
  public.write_shared_orchestration(uuid,text,integer,jsonb,text[]) to authenticated;

-- Publish only the visual tree, including for older clients calling save_member_tree directly.
create function private.public_phase7_member_tree(v jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'nodes', coalesce((select jsonb_agg(
      jsonb_strip_nulls(jsonb_build_object('id', left(n->>'id',100), 'name', left(n->>'name',48),
        'role', left(n->>'role',40),
        'x', case when jsonb_typeof(n->'x') = 'number' then n->'x' end,
        'y', case when jsonb_typeof(n->'y') = 'number' then n->'y' end,
        'available', case when jsonb_typeof(n->'available') = 'boolean' then n->'available' end,
        'capabilities', case when jsonb_typeof(n->'capabilities') = 'array' then (
          select coalesce(jsonb_agg(cap), '[]'::jsonb) from (
            select cap from jsonb_array_elements_text(n->'capabilities') cap
              where cap in ('code','research','review','security-review','test','database','debug','plan') limit 8
          ) c
        ) end))
    ) from (select n from jsonb_array_elements(case when jsonb_typeof(v->'nodes') = 'array' then v->'nodes' else '[]'::jsonb end) n where jsonb_typeof(n->'id') = 'string' limit 500) a), '[]'::jsonb),
    'edges', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id',left(e->>'id',120), 'from',left(e->>'from',100), 'to',left(e->>'to',100))))
      from (select e from jsonb_array_elements(case when jsonb_typeof(v->'edges') = 'array' then v->'edges' else '[]'::jsonb end) e where jsonb_typeof(e->'from') = 'string' and jsonb_typeof(e->'to') = 'string' limit 2000) b), '[]'::jsonb));
$$;
create function private.redact_phase7_member_tree() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.tree := private.public_phase7_member_tree(new.tree);
  return new;
end;
$$;
revoke all on function private.public_phase7_member_tree(jsonb), private.redact_phase7_member_tree() from public, anon, authenticated;
-- Keep exact copies of rows whose public JSON is redacted. This archive is maintenance-only.
create table private.phase7_tree_preimages (
  source_table text not null check (source_table in ('member_trees', 'project_trees')),
  original_row jsonb not null,
  archived_at timestamptz not null default now()
);
alter table private.phase7_tree_preimages enable row level security;
revoke all on table private.phase7_tree_preimages from public, anon, authenticated, service_role;

do $$
begin
  perform set_config('lock_timeout', '5s', true);
  lock table public.member_trees, public.project_trees in share row exclusive mode;
  insert into private.phase7_tree_preimages (source_table, original_row)
    select 'member_trees', to_jsonb(t) from public.member_trees t
    where t.tree is distinct from private.public_phase7_member_tree(t.tree)
    union all
    select 'project_trees', to_jsonb(t) from public.project_trees t
    where t.tree is distinct from private.public_phase7_member_tree(t.tree);

  create trigger member_trees_public_fields before insert or update of tree on public.member_trees
    for each row execute function private.redact_phase7_member_tree();
  update public.member_trees set tree = private.public_phase7_member_tree(tree)
    where tree is distinct from private.public_phase7_member_tree(tree);

  create trigger project_trees_public_fields before insert or update of tree on public.project_trees
    for each row execute function private.redact_phase7_member_tree();
  update public.project_trees set tree = private.public_phase7_member_tree(tree)
    where tree is distinct from private.public_phase7_member_tree(tree);

  if (select count(*) from private.phase7_tree_preimages) <> (
    select count(*) from private.phase7_tree_preimages p
    where (p.source_table = 'member_trees' and exists (
      select 1 from public.member_trees m where m.project_id = (p.original_row->>'project_id')::uuid
        and m.user_id = (p.original_row->>'user_id')::uuid
        and m.version = (p.original_row->>'version')::integer
        and m.tree = private.public_phase7_member_tree(p.original_row->'tree')
    )) or (p.source_table = 'project_trees' and exists (
      select 1 from public.project_trees t where t.project_id = (p.original_row->>'project_id')::uuid
        and t.version = (p.original_row->>'version')::integer
        and t.tree = private.public_phase7_member_tree(p.original_row->'tree')
    ))
  ) then raise exception 'phase7_tree_archive_verification_failed'; end if;
end;
$$;

