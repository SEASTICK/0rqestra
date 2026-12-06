# Protecting main and the deploy flows

Prepared in the repository, **not applied**: applying it needs the repository owner's settings access.
It is meant to stop accidents (a force-push, a deleted branch, a red merge, a deploy from a branch)
without slowing down the normal way of working, where Claude and Codex open pull requests and merge
them when CI is green.

## 1. Ruleset for main

`.github/rulesets/main-protection.json` is a branch ruleset for the default branch:

| Rule | Effect | Blocks normal work? |
|---|---|---|
| Restrict deletions | main cannot be deleted | No |
| Block force pushes | main's history cannot be rewritten | No (we never force-push main) |
| Require a pull request, **0 approvals** | no direct pushes to main; any merge method | No: we already merge through PRs, and no review is required |
| Require status checks `Check` and `Build` (Windows and macOS) | a PR merges only when CI is green | No: we already wait for green; branches need not be up to date |

There are no bypass actors, so this also applies to admins and to the agents (which act as the owner's
account). Tags are not covered, so the release workflow is unaffected. Feature branches are not covered.

Apply it: **Settings → Rules → Rulesets → New ruleset → Import a ruleset**, choose the JSON file, review,
**Create**. Or with the owner's token: `gh api -X POST repos/SEASTICK/0rqestra/rulesets --input .github/rulesets/main-protection.json`.
To pause it without deleting it, set its enforcement to *Disabled*.

When a check is renamed in `ci.yml`, update the ruleset too, or every PR waits for a check that never
comes.

## 2. CODEOWNERS

`.github/CODEOWNERS` asks the owner to look at changes to the deploy scripts, workflows, rulesets and
release tools. It does not block: the ruleset does not require code owner reviews. Turning on
"Require review from Code Owners" later would make every such PR wait for an approval, which the agents
cannot give for their own PRs; do that only together with a human reviewer routine.

## 3. Deploy environments

The Live Event Server workflow uses two GitHub environments (see `apps/live-server/deploy/README.md`):

| Environment | Deployment branches | Required reviewer | Secrets (environment secrets only) |
|---|---|---|---|
| `live-dev` | `main` only | none (dev deploys on every push to main) | `LIVE_ENV_DEPLOY_KEY`, `LIVE_ENV_KNOWN_HOSTS` |
| `live-commercial` | `main` only | the owner | `LIVE_ENV_DEPLOY_KEY`, `LIVE_ENV_KNOWN_HOSTS` |

The workflow already refuses to deploy from anything but main; the branch rule is the second lock. A
commercial deploy, rollback or status run then waits for the owner's approval in the Actions tab; dev
stays automatic. Do not add these secrets at repository level: then a workflow without an environment
could read them.

The desktop release workflow keeps its own approval issue (docs/release.md) and is not changed here.
