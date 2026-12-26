# Protecting main and the deploy flows

**Applied on 22 December 2026** as the ruleset *Protect main* (id 30241531), with the owner's approval. The JSON below is
the source; keep the live ruleset equal to it.
It is meant to stop accidents (a force-push, a deleted branch, a red merge, a deploy from a branch)
without slowing down the normal way of working, where Claude and Codex open pull requests and merge
them only after the required task approval and green CI. A ruleset's review count does not replace that approval.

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
**Create**. Or with the owner's token: `gh api -X POST repos/0rqestra/0rqestra/rulesets --input .github/rulesets/main-protection.json`.
To pause it without deleting it, set its enforcement to *Disabled*.

When a check is renamed in `ci.yml`, update the ruleset too, or every PR waits for a check that never
comes.

### Applied, 22 December 2026 UTC

Read back through the API after the owner created it: enforcement `active`, no bypass actors, target the default
branch, rules `pull_request` (0 approvals; merge, squash and rebase), `required_status_checks` (the four contexts
below, GitHub Actions, not strict), `deletion` and `non_fast_forward`. That equals the JSON above. The workflow fix
(#244) was merged first, and main 54a5b86 had all four checks green. Raising the review count to 1 is a separate
team decision.

### Readiness check, 20 December 2026 UTC

Read-only GitHub evidence currently reports `main.protected=false`, no enforced status checks, and an empty
repository ruleset list. The JSON above is a proposal in git, not an installed rule. No settings have been changed.

The Desktop workflow previously filtered PRs by path. Documentation, SQL and some tooling changes therefore never
produced the two required `Build` checks. Its PR trigger is now unfiltered, just like CI. All four checks run their
real test/build steps; no placeholder statuses or skipped matrix jobs are used. The existing push path filter remains
to avoid repackaging main for unrelated changes. Permissions and required check names are unchanged.

Before enabling protection, with the owner's explicit approval:

1. Review and merge the workflow fix through the normal approval process. Do not import the ruleset first and strand
   the open PRs behind missing checks.
2. Verify all four contexts on each current PR head, including SQL/docs-only and stacked PRs. Existing green `Check`
   runs can be reused. For older heads without `Build`, the owner can run the existing **Desktop app downloads** manual
   workflow on that exact PR branch; it already supports `workflow_dispatch`. Re-check the head SHA afterwards.
3. Only after coverage is verified, review/import the prepared ruleset through Settings with the owner's approval.
   Keep the four GitHub Actions check names, no bypass actors, and the agreed review policy. Do not weaken rules to
   compensate for a missing workflow.
4. Read back the live rules and verify they actually apply to main. Test enforcement using a disposable PR with a
   failing check; never push a deliberately broken change to main. Deployment environment approvals are separate.

`tools/required-checks.test.mjs` verifies that the prepared contexts match the matrix names and that PR triggers cannot
exclude docs/database/stacked changes. It cannot prove live GitHub settings or replace the owner's activation decision.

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
