-- A shared project no longer needs a GitHub repository: friends can share a project that is only a
-- chat, a team tree and files in 0rqestra. Both repository columns are set together or not at all.
-- repo_key (generated) is null for such a project, so unique (team_id, repo_key) does not apply to it.
-- Safe to run more than once.
alter table public.shared_projects alter column repo_owner drop not null;
alter table public.shared_projects alter column repo_name drop not null;
alter table public.shared_projects drop constraint if exists shared_projects_repo_both;
alter table public.shared_projects add constraint shared_projects_repo_both
  check ((repo_owner is null) = (repo_name is null));
